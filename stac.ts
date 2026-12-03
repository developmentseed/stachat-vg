import { mapLimit, request } from "./request.ts";

interface StacLink {
  rel: string;
  href: string;
  title?: string;
}

interface StacRecord {
  type?: string;
  id?: string;
  links?: StacLink[];
  collections?: StacRecord[];
}

interface Found {
  record: StacRecord;
  href: string;
}

const MAX_COLLECTIONS = 500;
const MAX_DEPTH = 3;
const MAX_FETCHES = 200;
const MAX_PARALLEL = 4;

const getJson = (url: string): Promise<StacRecord | null> =>
  request(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) })
    .then((res) => (res.ok ? (res.json() as Promise<StacRecord>) : null))
    .catch(() => null);

const linkTo = (record: StacRecord, rel: string, base: string) => {
  const href = record.links?.find((l) => l.rel === rel)?.href;
  return href ? new URL(href, base).href : null;
};

// An API lists collections in pages at its `data` link, a static catalog as `child` links: https://github.com/radiantearth/stac-api-spec/blob/main/collections/README.md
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
  let body = (await getJson(bigPage.href)) ?? (bigPage.href === first ? null : await getJson(first));
  let page: string | null = first;
  for (let fetches = 1; body && page && records.length < MAX_COLLECTIONS; fetches++) {
    records.push(...(body.collections ?? []).map((record) => ({ record, href: hrefOf(record) })));
    page = linkTo(body, "next", page);
    body = page && fetches < MAX_FETCHES ? await getJson(page) : null;
  }
  return { records: records.slice(0, MAX_COLLECTIONS), truncated: records.length > MAX_COLLECTIONS || page !== null };
}

async function walkChildren(root: StacRecord, url: string) {
  const childrenOf = (record: StacRecord, base: string) =>
    (record.links ?? []).filter((l) => l.rel === "child").map((l) => new URL(l.href, base).href);
  const records: Found[] = [];
  const seen = new Set<string>();
  let level = childrenOf(root, url);
  let truncated = false;
  for (let depth = 1; depth <= MAX_DEPTH && level.length; depth++) {
    const fresh = [...new Set(level)].filter((href) => !seen.has(href));
    const batch = fresh.slice(0, MAX_FETCHES - seen.size);
    truncated ||= batch.length < fresh.length;
    for (const href of batch) seen.add(href);
    const fetched = await mapLimit(batch, MAX_PARALLEL, async (href) => ({ href, record: await getJson(href) }));
    level = [];
    for (const { href, record } of fetched) {
      if (record?.type === "Collection") records.push({ record, href });
      else if (record?.type === "Catalog") level.push(...childrenOf(record, href));
    }
  }
  truncated ||= level.some((href) => !seen.has(href)) || records.length > MAX_COLLECTIONS;
  return { records: records.slice(0, MAX_COLLECTIONS), truncated };
}
