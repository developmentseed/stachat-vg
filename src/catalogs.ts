import { randomUUID } from "node:crypto";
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
export const DATA_DIR = process.env.STACHAT_DATA_DIR ?? path.join(import.meta.dirname, "..", "data");
await fs
  .mkdir(DATA_DIR, { recursive: true })
  .then(() => fs.access(DATA_DIR, fs.constants.W_OK))
  .catch((e: NodeJS.ErrnoException) => {
    throw new Error(`STACHAT_DATA_DIR ${DATA_DIR} is not a folder this server can write to (${e.code}).`);
  });
const catalogsFile = path.join(DATA_DIR, ".catalogs.json");

export async function readCatalogs(): Promise<Catalog[]> {
  const text = await fs.readFile(catalogsFile, "utf-8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return "[]";
    throw e;
  });
  let catalogs: unknown;
  try {
    catalogs = JSON.parse(text);
  } catch {}
  if (!Array.isArray(catalogs)) throw new Error(".catalogs.json is not a JSON list. Ask the user to fix or delete it by hand.");
  return catalogs;
}

export async function replaceFile(file: string, text: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, text);
  await fs.rename(temporary, file);
}

const writes = new PQueue({ concurrency: 1 });

export const updateCatalogs = (change: (catalogs: Catalog[]) => Catalog[]): Promise<Catalog[]> =>
  writes.add(async () => {
    const next = change(await readCatalogs());
    await replaceFile(catalogsFile, JSON.stringify(next, null, 2));
    return next;
  });

export const normalizeUrl = (url: string) => (URL.parse(url.trim())?.href ?? url.trim()).replace(/\/+$/, "");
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
export async function fetchCatalogTitle(
  url: string,
  timeoutMs = 10_000,
): Promise<{ title: string } | "busy" | "unreachable" | "redirected" | null> {
  const res = await request(url, {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e: unknown) => {
    if (e instanceof Error && e.name === "TimeoutError") return "busy" as const;
    if (e instanceof TypeError) return "unreachable" as const;
    throw e;
  });
  if (typeof res === "string") return res;
  if (!res.ok) {
    await res.body?.cancel();
    if (RETRY_STATUS.has(res.status)) return "busy";
    return res.status >= 300 && res.status < 400 ? "redirected" : null;
  }
  const body = (await res.json().catch(() => null)) as { stac_version?: unknown; links?: unknown; title?: unknown; id?: unknown } | null;
  if (!body?.stac_version || !Array.isArray(body.links)) return null;
  const title = [body.title, body.id].find((v): v is string => typeof v === "string" && v.trim().length > 0);
  return { title: (title ?? url).replace(/\s+/g, " ").trim().slice(0, 200) };
}
