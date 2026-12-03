import { mapLimit, request } from "./request.ts";

interface StacRecord {
  type?: unknown;
  id?: unknown;
  links?: unknown;
  collections?: unknown;
}

interface Found {
  record: StacRecord;
  href: string;
}

const MAX_COLLECTIONS = 500;
const MAX_DEPTH = 3;
const MAX_FETCHES = 200;
const MAX_PARALLEL = 4;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getJson = (url: string): Promise<StacRecord | null> =>
  request(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) })
    .then(async (res) => {
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body: unknown = await res.json();
      return isRecord(body) ? body : null;
    })
    .catch(() => null);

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

const linkTo = (record: StacRecord, rel: string, base: string) => linksTo(record, rel, base)[0] ?? null;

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
    linkTo(c, "self", listing.href) ?? `${listing.href.replace(/\/$/, "")}/${encodeURIComponent(String(c.id ?? ""))}`;
  const records: Found[] = [];
  const bigPage = new URL(first);
  if (!bigPage.searchParams.has("limit")) bigPage.searchParams.set("limit", "100");
  // Some APIs reject `limit`, and those get their default page.
  let body = (await getJson(bigPage.href)) ?? (bigPage.href === first ? null : await getJson(first));
  let page: string | null = first;
  for (let fetches = 1; body && page && records.length < MAX_COLLECTIONS; fetches++) {
    const listed = Array.isArray(body.collections) ? body.collections.filter(isRecord) : [];
    records.push(...listed.map((record) => ({ record, href: hrefOf(record) })));
    page = linkTo(body, "next", page);
    body = page && fetches < MAX_FETCHES ? await getJson(page) : null;
  }
  return { records: records.slice(0, MAX_COLLECTIONS), truncated: records.length > MAX_COLLECTIONS || page !== null };
}

async function walkChildren(root: StacRecord, url: string) {
  const records: Found[] = [];
  const seen = new Set<string>();
  let level = linksTo(root, "child", url);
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
      else if (record?.type === "Catalog") level.push(...linksTo(record, "child", href));
    }
  }
  truncated ||= level.some((href) => !seen.has(href)) || records.length > MAX_COLLECTIONS;
  return { records: records.slice(0, MAX_COLLECTIONS), truncated };
}
