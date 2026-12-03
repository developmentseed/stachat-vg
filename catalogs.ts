import fs from "node:fs/promises";
import path from "node:path";
import PQueue from "p-queue";
import { request, RETRY_STATUS } from "./request.ts";

export interface Catalog {
  url: string;
  title: string;
}

export const DEFAULT_CATALOG: Catalog = { url: "https://openveda.cloud/api/stac", title: "NASA VEDA (default)" };

// Files, not memory, because Claude Desktop runs several copies of a stdio server that share nothing else.
export const DATA_DIR = process.env.STACHAT_DATA_DIR ?? import.meta.dirname;
const catalogsFile = path.join(DATA_DIR, ".catalogs.json");

export const readCatalogs = (): Promise<Catalog[]> =>
  fs.readFile(catalogsFile, "utf-8").then(JSON.parse, (e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });

const writes = new PQueue({ concurrency: 1 });

// Reads the saved list right before writing, one change at a time, so parallel calls do not drop each other's change.
export const updateCatalogs = (change: (catalogs: Catalog[]) => Catalog[]): Promise<Catalog[]> =>
  writes.add(async () => {
    const next = change(await readCatalogs());
    const temporary = `${catalogsFile}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(next, null, 2));
    await fs.rename(temporary, catalogsFile);
    return next;
  });

export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");
export const listCatalogsText = (catalogs: Catalog[]) =>
  [DEFAULT_CATALOG, ...catalogs].map((c) => `${c.title}: ${c.url}`).join("\n");

export async function findCatalog(wanted?: string): Promise<Catalog | string> {
  if (!wanted) return DEFAULT_CATALOG;
  const saved = await readCatalogs();
  const all = [DEFAULT_CATALOG, ...saved];
  const address = normalizeUrl(wanted);
  const words = wanted.trim().toLowerCase();
  const found = all.find((c) => c.url === address) ?? all.find((c) => c.title.toLowerCase().includes(words));
  return (
    found ??
    `"${wanted}" is not a saved catalog. Use one of these, or call add_catalog first if the user gave a new address:\n${listCatalogsText(saved)}`
  );
}

// A STAC API landing page and a static catalog root both carry `stac_version` and `links`: https://github.com/radiantearth/stac-spec/blob/master/catalog-spec/catalog-spec.md
export async function fetchCatalogTitle(url: string, timeoutMs = 10_000): Promise<{ title: string } | "busy" | null> {
  const res = await request(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) }).catch(
    (e: unknown) => (e instanceof Error && e.name === "TimeoutError" ? "busy" : null),
  );
  if (res === "busy" || res === null) return res;
  if (RETRY_STATUS.has(res.status)) {
    await res.body?.cancel();
    return "busy";
  }
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { stac_version?: unknown; links?: unknown; title?: unknown; id?: unknown } | null;
  if (!body?.stac_version || !Array.isArray(body.links)) return null;
  const title = [body.title, body.id].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return { title: (title ?? url).replace(/\s+/g, " ").trim().slice(0, 200) };
}
