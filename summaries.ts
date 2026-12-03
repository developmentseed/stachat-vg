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
}

interface CachedSummary {
  at: number;
  collections: CollectionSummary[];
  truncated: boolean;
}

export const SLOW_DOWN =
  "The catalog is busy or did not answer in time, even after waiting. Tell the user and do not call it again for a few minutes.";

const SUMMARY_TTL_MS = 24 * 60 * 60 * 1000;
const summaryCacheFile = path.join(DATA_DIR, ".summary-index.json");

const str = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const day = (iso: string) => iso.slice(0, 10) || null;

// STAC descriptions may use CommonMark: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#collection-fields
const plain =(value: unknown, max: number) =>
  str(value)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

export function lineOf(c: CollectionSummary): string {
  const dates = c.start ? `${c.start} to ${c.end ?? "now"}` : "No dates";
  const [west, , east] = c.bbox ?? [];
  const area = !c.bbox
    ? "Area unknown"
    : east - west >= 350
      ? "Global"
      : `Area [${c.bbox.map((v) => Math.round(v * 10) / 10).join(", ")}]`;
  return `${c.id}: ${c.title}. ${dates}. ${area}.`;
}

function toSummary(c: Record<string, unknown>): CollectionSummary {
  const extent = c.extent;
  const [start, end] = list(list(field(field(extent, "temporal"), "interval"))[0]);
  const corners = list(list(field(field(extent, "spatial"), "bbox"))[0]);
  // A 3D bbox lists heights after each corner: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#spatial-extent-object
  const bbox = corners.length === 6 ? [corners[0], corners[1], corners[3], corners[4]] : corners;
  const keywords = list(c.keywords).filter((k) => typeof k === "string");
  return {
    id: str(c.id),
    title: str(c.title) || str(c.id),
    bbox: bbox.length === 4 && bbox.every(Number.isFinite) ? (bbox as number[]) : null,
    start: day(str(start)),
    end: day(str(end)),
    text: plain(`${keywords.join(" ")} ${str(c.description)}`, 600).toLowerCase(),
  };
}

const readSummaryCache = (): Promise<Record<string, CachedSummary>> =>
  fs
    .readFile(summaryCacheFile, "utf-8")
    .then(JSON.parse)
    .then((cache: Record<string, CachedSummary>) => (isRecord(cache) ? cache : {}))
    .catch(() => ({}));
const isFresh = (entry: CachedSummary | undefined): entry is CachedSummary => !!entry && Date.now() - entry.at < SUMMARY_TTL_MS;

const cacheWrites = new PQueue({ concurrency: 1 });

const cacheSummary = (url: string, entry: CachedSummary) =>
  cacheWrites.add(async () => {
    const all = await readSummaryCache();
    all[url] = entry;
    const fresh = Object.fromEntries(Object.entries(all).filter(([, e]) => isFresh(e)));
    await replaceFile(summaryCacheFile, JSON.stringify(fresh));
  });

export async function summaryOf(catalog: Catalog): Promise<{ collections: CollectionSummary[]; notes: string } | string> {
  const cached = (await readSummaryCache())[catalog.url];
  let entry: CachedSummary;
  let notes = "";
  if (isFresh(cached)) {
    entry = cached;
    const hours = Math.floor((Date.now() - entry.at) / 3_600_000);
    notes = hours ? ` Read ${hours} h ago.` : " Read under an hour ago.";
  } else {
    const read = await readCollections(catalog.url);
    if (!read) return `${catalog.title} did not answer.`;
    if (read.refused && !read.records.length) return SLOW_DOWN;
    entry = { at: Date.now(), collections: read.records.map(({ record }) => toSummary(record)), truncated: read.truncated };
    if (read.refused) notes = " The catalog refused some requests, so the list may be incomplete.";
    else if (read.records.length) await cacheSummary(catalog.url, entry).catch((e: unknown) => console.error(`summary cache not written: ${e}`));
  }
  if (entry.truncated) notes = ` Only the first ${entry.collections.length} were read.${notes}`;
  return { collections: entry.collections, notes };
}
