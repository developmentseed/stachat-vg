import fs from "node:fs/promises";
import path from "node:path";
import PQueue from "p-queue";
import { type Catalog, DATA_DIR, replaceFile } from "./catalogs.ts";
import { isRecord, readCollections } from "./stac.ts";

interface CollectionSummary {
  id: string;
  title: string;
  bbox: number[] | null;
  start: string | null;
  end: string | null;
  text: string;
  href: string;
  detail: ReturnType<typeof toDetail>;
}

interface CachedSummary {
  at: number;
  collections: CollectionSummary[];
  truncated: boolean;
  timedOut?: boolean;
  skipped?: boolean;
}

export const NOT_ALLOWED = "this server does not request (not https, or on a private network)";

export const SLOW_DOWN =
  "The catalog is busy or did not answer in time, even after waiting. Tell the user and do not call it again for a few minutes.";

const SUMMARY_TTL_MS = 24 * 60 * 60 * 1000;
const summaryCacheFile = path.join(DATA_DIR, ".summary-index.json");

export const str = (value: unknown) => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
export const day = (iso: string) => iso.slice(0, 10) || null;

export function corners(value: unknown): number[] | null {
  const all = list(value);
  // A 3D bbox lists heights after each corner: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#spatial-extent-object
  const bbox = all.length === 6 ? [all[0], all[1], all[3], all[4]] : all;
  return bbox.length === 4 && bbox.every(Number.isFinite) ? (bbox as number[]) : null;
}

// STAC descriptions may use CommonMark: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#collection-fields
export const plain =(value: unknown, max: number) =>
  str(value)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const isGlobal = (bbox: number[]) => bbox[2] - bbox[0] >= 350;

export function lineOf(c: CollectionSummary): string {
  const dates = c.start ? `${c.start} to ${c.end ?? "now"}` : "No dates";
  const area = !c.bbox
    ? "Area unknown"
    : isGlobal(c.bbox)
      ? "Global"
      : `Area [${c.bbox.map((v) => Math.round(v * 10) / 10).join(", ")}]`;
  return `${c.id}: ${c.title}. ${dates}. ${area}.`;
}

const FILLER = new Set("the and for from with over per into via data dataset datasets product products version".split(" "));

export function overviewFacts(collections: CollectionSummary[]) {
  const starts = collections.flatMap((c) => c.start ?? []).sort();
  const ends = collections.filter((c) => c.start).map((c) => c.end);
  const global = collections.filter((c) => c.bbox && isGlobal(c.bbox)).length;
  const unknown = collections.filter((c) => !c.bbox).length;
  const counts = new Map<string, number>();
  for (const c of collections) {
    const words = new Set(c.title.toLowerCase().split(/[^\p{L}\p{N}]+/u));
    for (const w of words) {
      if (w.length >= 3 && w.length <= 30 && !/^\d+$/.test(w) && !FILLER.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
    }
  }
  return {
    start: starts[0] ?? null,
    end: ends.includes(null) ? null : (ends.sort().at(-1) ?? null),
    global,
    regional: collections.length - global - unknown,
    unknown,
    words: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 25),
  };
}

export function overviewOf(collections: CollectionSummary[]): string {
  const { start, end, global, regional, unknown, words } = overviewFacts(collections);
  const span = start ? `Dated ${start} to ${end ?? "now"}` : "No dates";
  return `${span}. ${global} global, ${regional} regional${unknown ? `, ${unknown} with no area` : ""}.${words.length ? ` Most frequent words in titles: ${words.map(([w, n]) => `${w} (${n})`).join(", ")}.` : ""}`;
}

export function rank(collections: CollectionSummary[], words: string[]): CollectionSummary[] {
  const joined = words.join("");
  return collections
    .map((c) => {
      const name = `${c.id} ${c.title}`.toLowerCase();
      const all = `${name} ${c.text}`;
      const tokens = name.split(/[^\p{L}\p{N}]+/u);
      const found = words.filter((w) => all.includes(w)).length;
      const named = words.length > 1 && tokens.includes(joined) ? 2 * words.length : words.reduce((n, w) => n + (tokens.includes(w) ? 2 : name.includes(w) ? 1 : 0), 0);
      const leads = c.id.toLowerCase().startsWith(joined) ? 1 : 0;
      return { c, found, order: named + leads };
    })
    .filter((h) => h.found > 0)
    .sort((a, b) => b.found - a.found || b.order - a.order)
    .map((h) => h.c);
}

function toSummary(c: Record<string, unknown>) {
  const extent = c.extent;
  const [start, end] = list(list(field(field(extent, "temporal"), "interval"))[0]);
  const keywords = list(c.keywords).filter((k) => typeof k === "string");
  return {
    id: str(c.id),
    title: str(c.title) || str(c.id),
    bbox: corners(list(field(field(extent, "spatial"), "bbox"))[0]),
    start: day(str(start)),
    end: day(str(end)),
    text: plain(`${keywords.join(" ")} ${str(c.description)}`, 600).toLowerCase(),
  };
}

const entries = (value: unknown) => (isRecord(value) ? Object.entries(value) : []);
const texts = (value: unknown, max: number) => list(value).map((v) => plain(v, max)).filter(Boolean);
const webUrl = (href: unknown, base: string) => {
  const url = typeof href === "string" ? URL.parse(href, base) : null;
  return url?.protocol === "https:" || url?.protocol === "http:" ? url.href : null;
};
const CARD_LINKS = new Map([["about", "About"], ["license", "License"], ["cite-as", "Cite"], ["describedby", "Documentation"]]);
const NOT_A_MEASURE = /default|thumbnail|render|metadata|preview/i;

export function toDetail(c: Record<string, unknown>, base: string) {
  const gsd = c.gsd ?? list(field(c.summaries, "gsd"))[0];
  const variables = entries(c["cube:variables"]).map(([key, v]) => {
    const unit = plain(field(v, "unit"), 20);
    return `${plain(field(v, "description"), 60) || plain(key, 60)}${unit ? ` (${unit})` : ""}`;
  });
  const assets = entries(c.item_assets)
    .map(([key, v]) => plain(field(v, "title"), 80) || plain(key, 80))
    .filter((title) => title && !NOT_A_MEASURE.test(title));
  return {
    providers: list(c.providers)
      .flatMap((p) => {
        const name = plain(field(p, "name"), 100);
        return name ? [{ name, roles: texts(field(p, "roles"), 20).slice(0, 4) }] : [];
      })
      .slice(0, 5),
    license: plain(c.license, 60) || null,
    keywords: texts(c.keywords, 40).slice(0, 12),
    cadence: plain(c["dashboard:time_density"], 20) || null,
    resolution: typeof gsd === "number" && gsd > 0 && Number.isFinite(gsd) ? `${gsd} m` : null,
    measures: (variables.length ? variables : assets).slice(0, 12),
    description: plain(c.description, 1500),
    links: list(c.links)
      .flatMap((l) => {
        const kind = CARD_LINKS.get(str(field(l, "rel")));
        const href = webUrl(field(l, "href"), base);
        return kind && href ? [{ label: plain(field(l, "title"), 60) || kind, href }] : [];
      })
      .slice(0, 6),
  };
}

const readSummaryCache = (): Promise<Record<string, CachedSummary>> =>
  fs
    .readFile(summaryCacheFile, "utf-8")
    .then(JSON.parse)
    .then((cache: Record<string, CachedSummary>) => (isRecord(cache) ? cache : {}))
    .catch(() => ({}));
const isFresh = (entry: CachedSummary | undefined): entry is CachedSummary =>
  !!entry && Date.now() - entry.at < SUMMARY_TTL_MS && entry.collections.every((c) => typeof c.href === "string" && isRecord(c.detail));

const cacheWrites = new PQueue({ concurrency: 1 });

const cacheSummary = (url: string, entry: CachedSummary) =>
  cacheWrites.add(async () => {
    const all = await readSummaryCache();
    all[url] = entry;
    const fresh = Object.fromEntries(Object.entries(all).filter(([, e]) => isFresh(e)));
    await replaceFile(summaryCacheFile, JSON.stringify(fresh));
  });

type Summary = { collections: CollectionSummary[]; notes: string; refused: boolean } | string;

function withNotes(entry: CachedSummary, notes: string, refused: boolean): Summary {
  if (entry.skipped) notes = ` Some links point at addresses ${NOT_ALLOWED}, so the list may be incomplete.${notes}`;
  if (entry.timedOut) notes = ` Some links did not answer in time, so the list may be incomplete.${notes}`;
  if (entry.truncated) notes = ` Only the first ${entry.collections.length} were read.${notes}`;
  return { collections: entry.collections, notes, refused };
}

async function readSummary(catalog: Catalog, timeoutMs?: number): Promise<Summary> {
  const read = await readCollections(catalog.url, timeoutMs);
  if (!read) return `${catalog.title} did not answer.`;
  if (read.refused && !read.records.length) return SLOW_DOWN;
  if (read.skipped && !read.records.length) return `None of the collections of ${catalog.title} could be read. Some of its links point at addresses ${NOT_ALLOWED}.`;
  const entry = { at: Date.now(), collections: read.records.map(({ record, href }) => ({ ...toSummary(record), href, detail: toDetail(record, href) })), truncated: read.truncated, timedOut: read.timedOut, skipped: read.skipped };
  if (read.refused) return withNotes(entry, " The catalog refused some requests, so the list may be incomplete.", true);
  if (read.records.length) await cacheSummary(catalog.url, entry).catch((e: unknown) => console.error(`summary cache not written: ${e}`));
  return withNotes(entry, "", false);
}

export const BUSY_MS = 5 * 60 * 1000;
const reads = new Map<string, { at: number; reply: Promise<Summary> }>();

export async function summaryOf(catalog: Catalog, timeoutMs?: number, busyMs = BUSY_MS): Promise<Summary> {
  const cached = (await readSummaryCache())[catalog.url];
  if (isFresh(cached)) {
    const hours = Math.floor((Date.now() - cached.at) / 3_600_000);
    return withNotes(cached, hours ? ` Read ${hours} h ago.` : " Read under an hour ago.", false);
  }
  const held = reads.get(catalog.url);
  if (held && Date.now() - held.at < busyMs) return held.reply;
  const reply = readSummary(catalog, timeoutMs);
  reads.set(catalog.url, { at: Infinity, reply });
  reply.then(
    (done) => (typeof done === "string" || done.refused ? reads.set(catalog.url, { at: Date.now(), reply }) : reads.delete(catalog.url)),
    () => reads.delete(catalog.url),
  );
  return reply;
}
