import fs from "node:fs/promises";
import path from "node:path";
import { request } from "./request.ts";

export interface Catalog {
  url: string;
  title: string;
}

export const DEFAULT_CATALOG: Catalog = { url: "https://openveda.cloud/api/stac", title: "NASA VEDA (default)" };

// A file, not memory, because Claude Desktop runs several copies of a stdio server that share nothing else.
const catalogsFile = path.join(import.meta.dirname, ".catalogs.json");

export const readCatalogs = (): Promise<Catalog[]> => fs.readFile(catalogsFile, "utf-8").then(JSON.parse, () => []);
export const writeCatalogs = (catalogs: Catalog[]) => fs.writeFile(catalogsFile, JSON.stringify(catalogs, null, 2));
export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");
export const listCatalogsText = (catalogs: Catalog[]) =>
  [DEFAULT_CATALOG, ...catalogs].map((c) => `${c.title}: ${c.url}`).join("\n");

const BUSY = new Set([429, 503, 504]);

// A STAC API landing page and a static catalog root both carry `stac_version` and `links`.
export async function fetchCatalogTitle(url: string): Promise<{ title: string } | "busy" | null> {
  const res = await request(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(
    () => null,
  );
  if (res && BUSY.has(res.status)) return "busy";
  if (!res?.ok) return null;
  const body = (await res.json().catch(() => null)) as { stac_version?: unknown; links?: unknown; title?: unknown; id?: unknown } | null;
  if (!body?.stac_version || !Array.isArray(body.links)) return null;
  const title = [body.title, body.id].find((v): v is string => typeof v === "string" && v.length > 0);
  return { title: title ?? url };
}
