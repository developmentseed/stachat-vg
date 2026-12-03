import { mapLimit, request } from "./request.ts";

export interface StacLink {
  rel: string;
  href: string;
  title?: string;
}

export interface StacRecord {
  type?: string;
  id?: string;
  links?: StacLink[];
  collections?: StacRecord[];
}

export interface Found {
  record: StacRecord;
  href: string;
}

const MAX_COLLECTIONS = 500;
const MAX_DEPTH = 3;
const MAX_FETCHES = 200;
const MAX_PARALLEL = 4;

export const getJson = (url: string) =>
  request(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) }).then(
    (res) => (res.ok ? (res.json() as Promise<StacRecord>) : null),
    () => null,
  );

export const linkTo = (record: StacRecord, rel: string, base: string) => {
  const href = record.links?.find((l) => l.rel === rel)?.href;
  return href ? new URL(href, base).href : null;
};

// A STAC API lists collections page by page at its `data` link, a static catalog links them as `child`:
// https://github.com/radiantearth/stac-api-spec/blob/main/collections/README.md
export async function readCollections(url: string): Promise<{ records: Found[]; truncated: boolean } | null> {
  const root = await getJson(url);
  if (!root) return null;
  const page = linkTo(root, "data", url);
  return page ? readPages(page) : walkChildren(root, url);
}

async function readPages(first: string) {
  const listing = new URL(first);
  listing.search = "";
  const hrefOf = (c: StacRecord) =>
    linkTo(c, "self", listing.href) ?? `${listing.href.replace(/\/$/, "")}/${encodeURIComponent(c.id ?? "")}`;
  const records: Found[] = [];
  const bigPage = new URL(first);
  if (!bigPage.searchParams.has("limit")) bigPage.searchParams.set("limit", "100");
  // Some APIs reject `limit`, and those get their default page.
  let body = (await getJson(bigPage.href)) ?? (await getJson(first));
  let page: string | null = first;
  while (body && page && records.length < MAX_COLLECTIONS) {
    records.push(...(body.collections ?? []).map((record) => ({ record, href: hrefOf(record) })));
    page = linkTo(body, "next", page);
    body = page ? await getJson(page) : null;
  }
  return { records: records.slice(0, MAX_COLLECTIONS), truncated: records.length >= MAX_COLLECTIONS };
}

async function walkChildren(root: StacRecord, url: string) {
  const childrenOf = (record: StacRecord, base: string) =>
    (record.links ?? []).filter((l) => l.rel === "child").map((l) => new URL(l.href, base).href);
  const records: Found[] = [];
  let level = childrenOf(root, url);
  let fetches = 0;
  let truncated = false;
  for (let depth = 1; depth <= MAX_DEPTH && level.length; depth++) {
    const batch = level.slice(0, MAX_FETCHES - fetches);
    truncated ||= batch.length < level.length;
    fetches += batch.length;
    const fetched = await mapLimit(batch, MAX_PARALLEL, async (href) => ({ href, record: await getJson(href) }));
    level = [];
    for (const { href, record } of fetched) {
      if (record?.type === "Collection") records.push({ record, href });
      else if (record?.type === "Catalog") level.push(...childrenOf(record, href));
    }
  }
  truncated ||= level.length > 0 || records.length > MAX_COLLECTIONS;
  return { records: records.slice(0, MAX_COLLECTIONS), truncated };
}
