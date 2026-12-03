import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { mapLimit, request, RETRY_STATUS } from "./request.ts";

type StacRecord = Record<string, unknown>;

interface Found {
  record: StacRecord;
  href: string;
}

interface Progress {
  refused: boolean;
  timedOut: boolean;
  skipped: boolean;
}

const MAX_COLLECTIONS = 500;
const MAX_DEPTH = 3;
const MAX_FETCHES = 200;
const MAX_PARALLEL = 4;
const MAX_REDIRECTS = 5;

export const isRecord = (value: unknown): value is StacRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const PRIVATE = new BlockList();
for (const range of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "::/96", "fc00::/7", "fe80::/10"]) {
  const [net, bits] = range.split("/");
  PRIVATE.addSubnet(net, Number(bits), isIP(net) === 6 ? "ipv6" : "ipv4");
}
const isPrivate = (ip: string) => PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

export async function mayRequest(catalog: string, address: string): Promise<boolean> {
  const url = URL.parse(address);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
  if (url.origin === URL.parse(catalog)?.origin) return true;
  if (url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  return ips.length > 0 && !ips.some(isPrivate);
}

export async function getJson(url: string, catalog: string, progress: Progress, timeoutMs = 15_000): Promise<StacRecord | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!(await mayRequest(catalog, url))) {
        progress.skipped = true;
        return null;
      }
      const res = await request(url, { headers: { accept: "application/json" }, redirect: "manual", signal });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (location || !res.ok) {
        progress.refused ||= RETRY_STATUS.has(res.status);
        await res.body?.cancel();
        if (!location) return null;
        url = new URL(location, url).href;
        continue;
      }
      const body: unknown = await res.json();
      return isRecord(body) ? body : null;
    }
  } catch (e) {
    progress.timedOut ||= e instanceof Error && e.name === "TimeoutError";
  }
  return null;
}

const resolve = (href: unknown, base: string) => {
  try {
    return typeof href === "string" ? new URL(href, base).href : null;
  } catch {
    return null;
  }
};

const linksTo = (record: StacRecord, rel: string, base: string) =>
  (Array.isArray(record.links) ? record.links : [])
    .filter((l) => isRecord(l) && l.rel === rel)
    .flatMap((l) => resolve(l.href, base) ?? []);

export const linkTo = (record: StacRecord, rel: string, base: string) => linksTo(record, rel, base)[0] ?? null;

// An API lists collections in pages at its `data` link, a static catalog as `child` links: https://github.com/radiantearth/stac-api-spec/blob/main/collections/README.md
export async function readCollections(
  url: string,
  timeoutMs?: number,
): Promise<{ records: Found[]; truncated: boolean; refused: boolean; timedOut?: boolean; skipped?: boolean } | null> {
  const progress = { refused: false, timedOut: false, skipped: false };
  const get = (href: string) => getJson(href, url, progress, timeoutMs);
  const root = await get(url);
  if (!root) return progress.refused || progress.timedOut ? { records: [], truncated: true, refused: true } : null;
  const page = linkTo(root, "data", url);
  const read = page ? await readPages(page, progress, get) : await walkChildren(root, url, get);
  const refused = progress.refused || (progress.timedOut && (page !== null || !read.records.length));
  return { ...read, refused, timedOut: !refused && progress.timedOut, skipped: progress.skipped };
}

type Get = (href: string) => Promise<StacRecord | null>;

async function readPages(first: string, progress: Progress, get: Get) {
  const listing = new URL(first);
  listing.search = "";
  const hrefOf = (c: StacRecord) =>
    linkTo(c, "self", listing.href) ?? `${listing.href.replace(/\/$/, "")}/${encodeURIComponent(String(c.id ?? ""))}`;
  const records: Found[] = [];
  const bigPage = new URL(first);
  if (!bigPage.searchParams.has("limit")) bigPage.searchParams.set("limit", "100");
  // Some APIs reject `limit`, and those get their default page.
  let body = await get(bigPage.href);
  if (!body && !progress.refused && !progress.timedOut && bigPage.href !== first) body = await get(first);
  let page: string | null = first;
  for (let fetches = 1; body && page; fetches++) {
    const listed = Array.isArray(body.collections) ? body.collections.filter(isRecord) : [];
    records.push(...listed.map((record) => ({ record, href: hrefOf(record) })));
    page = linkTo(body, "next", page);
    body = page && fetches < MAX_FETCHES && records.length < MAX_COLLECTIONS ? await get(page) : null;
  }
  return { records: records.slice(0, MAX_COLLECTIONS), truncated: records.length > MAX_COLLECTIONS || page !== null };
}

async function walkChildren(root: StacRecord, url: string, get: Get) {
  const records: Found[] = [];
  const seen = new Set<string>();
  let level = linksTo(root, "child", url);
  let truncated = false;
  for (let depth = 1; depth <= MAX_DEPTH && level.length; depth++) {
    const fresh = [...new Set(level)].filter((href) => !seen.has(href));
    const batch = fresh.slice(0, MAX_FETCHES - seen.size);
    truncated ||= batch.length < fresh.length;
    for (const href of batch) seen.add(href);
    const fetched = await mapLimit(batch, MAX_PARALLEL, async (href) => ({ href, record: await get(href) }));
    level = [];
    for (const { href, record } of fetched) {
      if (record?.type === "Collection") records.push({ record, href });
      else if (record?.type === "Catalog") level.push(...linksTo(record, "child", href));
    }
  }
  truncated ||= level.some((href) => !seen.has(href));
  return { records, truncated };
}
