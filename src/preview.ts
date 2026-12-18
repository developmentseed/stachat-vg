import { request } from "./request.ts";
import { getJson, isRecord, linkTo, mayRequest } from "./stac.ts";
import { BUSY_MS, corners, day, field, list, NOT_ALLOWED, plain, str } from "./summaries.ts";

export const VEDA_TILER = "https://openveda.cloud/api/raster";
export const TRY_LATER = "The catalog is busy or did not answer in time, even after waiting. Try again in a few minutes.";
const RENDER_KEYS = new Set(["assets", "expression", "rescale", "colormap_name", "colormap", "bidx", "asset_bidx", "nodata", "resampling", "color_formula"]);
const NO_DATA_THERE = "This collection has no data in the area asked for, so the map is empty there. Another dataset may cover it.";

type Preview =
  | {
      available: true;
      tiles: string;
      datetime: string;
      dates: string[];
      span: [string, string] | null;
      bounds: number[] | null;
      dashed: boolean;
      range: number[] | null;
      colormap: string | null;
      item: string | null;
      notes: string[];
    }
  | { available: false; reason: string };

// A bbox with west past east crosses the antimeridian: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#spatial-extent-object
const eastOf = (w: number, e: number) => (w > e ? e + 360 : e);

// Some catalogs list a collection bbox in the wrong axis order, which puts it somewhere else.
export const contains = ([w, s, e, n]: number[], [iw, is, ie, inn]: number[]) => {
  const east = eastOf(w, e);
  const shift = iw < w ? 360 : 0;
  const holdsLongitudes = east - w >= 360 || (w <= iw + shift && eastOf(iw, ie) + shift <= east);
  return holdsLongitudes && s <= is && n >= inn && s < n;
};

// S3 reads a key with an empty path segment as another object, so this repairs a catalog's "//" typo.
export const singleSlashes = (href: string) => {
  const url = URL.parse(href);
  if (!url) return href;
  url.pathname = url.pathname.replace(/\/{2,}/g, "/");
  return url.href;
};

// A tiler outside the bucket's account cannot read a bucket address, but a public bucket also answers on the web.
export const overHttps = (href: string) => href.replace(/^s3:\/\/([^/]+)\//, "https://$1.s3.amazonaws.com/");

export const nearestDay = (days: [string, ...string[]], wanted: string) => {
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(wanted));
  return days.reduce((best, d) => (gap(d) < gap(best) ? d : best));
};

const dateOf = (value: unknown) => {
  const d = day(str(value));
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

export const itemDays = (item: unknown) => {
  const props = field(item, "properties");
  const at = dateOf(field(props, "datetime"));
  return [dateOf(field(props, "start_datetime")) ?? at, dateOf(field(props, "end_datetime")) ?? at];
};

export function periodicDay(wanted: string | undefined, lastItem: unknown, [from, to]: [string, string]): string {
  const [start, end] = itemDays(lastItem);
  if (!wanted) return start ?? to;
  if (!start || !end) return wanted < from ? from : wanted > to ? to : wanted;
  return start <= wanted && wanted <= end ? wanted : start;
}

export const dayNote = (wanted: string | undefined, drawn: string) =>
  wanted && drawn !== wanted ? `No data for ${wanted}, so the map shows ${drawn}.` : null;

function renderParams(render: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(render)) {
    if (!RENDER_KEYS.has(key)) continue;
    for (const v of (Array.isArray(value) ? value : [value]).slice(0, 10)) {
      const text = Array.isArray(v) ? v.join(",") : isRecord(v) ? JSON.stringify(v) : String(v ?? "");
      if (text && text.length <= 2000) params.append(key, text);
    }
  }
  return params;
}

// Catalogs compute a collection's area and its items' areas apart, so an item can stick out of it by a hair.
const widened = ([w, s, e, n]: number[]) => {
  const dx = ((e - w + 360) % 360 || 360) / 100;
  const dy = (n - s) / 100;
  return [w - dx, s - dy, e + dx, n + dy];
};

// pgstac lists the newest item first, so with a `datetime` of `../<day>` the first item is the one on that day or the last before it.
async function firstItem(record: Record<string, unknown>, href: string, get: (url: string) => Promise<unknown>, query: Record<string, string>) {
  const page = linkTo(record, "items", href);
  if (!page) {
    const one = Object.keys(query).length ? null : linkTo(record, "item", href);
    const read = one ? await get(one) : null;
    return isRecord(read) ? { ...read, links: [{ rel: "self", href: one }, ...list(read.links)] } : undefined;
  }
  const url = new URL(page);
  url.searchParams.set("limit", "1");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const features = field(await get(url.href), "features");
  return Array.isArray(features) ? (features[0] ?? null) : undefined;
}

const MAX_STATISTICS_BYTES = 100_000;

async function statistics(tiler: string, file: string) {
  let body: unknown;
  try {
    const res = await request(`${tiler}/cog/statistics?url=${encodeURIComponent(file)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      return undefined;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_STATISTICS_BYTES) return undefined;
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  } catch {
    return undefined;
  }
  const bands = Object.values(isRecord(body) ? body : {}).slice(0, 3).map((b) => [field(b, "percentile_2"), field(b, "percentile_98")]);
  return bands.length && bands.every((pair) => pair.every(Number.isFinite)) ? (bands as number[][]) : undefined;
}

const round = (n: number) => Number(n.toPrecision(6));
const publicHttps = (address: string) => mayRequest("", address);

async function fileTiles(item: unknown, base: string, tiler: string) {
  const listed = field(item, "assets");
  const assets = Object.entries(isRecord(listed) ? listed : {}).slice(0, 100);
  const tiffs = assets.filter(([, a]) => /tiff/i.test(str(field(a, "type"))) || /\.tiff?$/i.test(str(field(a, "href"))));
  const score = (a: unknown) => (/cloud-optimized/i.test(str(field(a, "type"))) ? 1 : 0) + (list(field(a, "roles")).includes("visual") ? 2 : 0);
  const [key, asset] = tiffs.reduce<[string, unknown] | []>((best, t) => (!best.length || score(t[1]) > score(best[1]) ? t : best), []);
  if (!key) return "The collection's item has no GeoTIFF file, so the tiler has nothing to draw.";
  const given = URL.parse(str(field(asset, "href")), base)?.href;
  if (!given) return "The collection's item gives no readable address for its file.";
  const tries: [string, string?][] = [
    [given],
    [singleSlashes(given), "The catalog's address for this file has a double slash, which its host refuses. The preview reads it with a single slash."],
    [overHttps(given), "The catalog gives this file a bucket address. The preview reads it over the bucket's public web address."],
  ];
  let readable = false;
  for (const [file, note] of tries.filter(([f], i) => tries.findIndex(([g]) => g === f) === i)) {
    if (!(await publicHttps(file))) continue;
    readable = true;
    const bands = await statistics(tiler, file);
    if (!bands) continue;
    const rgb = bands.length >= 3;
    const drawn = bands.slice(0, rgb ? 3 : 1).map((pair) => pair.map(round));
    const flat = drawn.some(([low, high]) => low === high);
    if (flat && !rgb) return "The collection's file holds one value almost everywhere, so a colour map would show nothing.";
    const stored = flat || (rgb && list(field(asset, "roles")).includes("visual"));
    const params = new URLSearchParams({ url: file });
    if (!stored) for (const [low, high] of drawn) params.append("rescale", `${low},${high}`);
    for (const b of rgb ? ["1", "2", "3"] : ["1"]) params.append("bidx", b);
    if (!rgb) params.set("colormap_name", "viridis");
    const name = plain(field(asset, "title"), 80) || plain(key, 80);
    return {
      tiles: `${tiler}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}?${params}`,
      range: rgb ? null : drawn[0],
      colormap: rgb ? null : "viridis",
      notes: [
        `Shows one file of this collection (${name}, item ${plain(field(item, "id"), 100) || "unnamed"}) through the shared tiler, ${stored ? "in the colours stored in it" : "coloured from its 2nd to 98th percentile"}. It is not the whole collection.`,
        ...(note ? [note] : []),
      ],
    };
  }
  return readable
    ? "The shared tiler could not read this collection's file. It may not be public, or not a cloud-optimized GeoTIFF."
    : `The collection's file is at an address ${NOT_ALLOWED}, so the shared tiler is not given it.`;
}

// The tiler's collection tiles refuse the colour scales it adds, such as `nlcd`, its search tiles take them: https://github.com/NASA-IMPACT/veda-backend/blob/c9050fb0851964c95febc8c60f1bd8449e5feab1/raster_api/runtime/src/app.py
async function registerSearch(tiler: string, collection: string, datetime: string) {
  try {
    const res = await request(`${tiler}/searches/register`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ collections: [collection], datetime }),
      signal: AbortSignal.timeout(15_000),
    });
    const id = str(field(await res.json(), "id"));
    return res.ok && /^\w{1,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

async function readPreview(
  catalog: string,
  href: string,
  id: string,
  datetime?: string,
  bbox?: number[],
  { tiler = VEDA_TILER, fromFile = false } = {},
): Promise<Preview> {
  const progress = { refused: false, timedOut: false, skipped: false };
  const get = (url: string) => getJson(url, catalog, progress);
  const record = await get(href);
  if (progress.skipped) return { available: false, reason: `The catalog keeps this collection at an address ${NOT_ALLOWED}.` };
  if (!record || record.id !== id) {
    return { available: false, reason: progress.refused || progress.timedOut ? TRY_LATER : "The catalog did not return this collection." };
  }
  const renders = isRecord(record.renders) ? record.renders : {};
  const render = renders.dashboard ?? Object.values(renders)[0];
  if (!fromFile && !isRecord(render)) return { available: false, reason: "The catalog gives no display settings for this collection, so the tiler cannot colour it." };
  const listed = [...new Set(list(field(record.summaries, "datetime")).map(dateOf).filter((d) => d !== null))].sort().slice(-500);
  const [from, to] = list(list(field(field(record.extent, "temporal"), "interval"))[0]).map(dateOf);
  const span: [string, string] | null =
    record["dashboard:is_periodic"] !== false && from ? [from, to ?? new Date().toISOString().slice(0, 10)] : null;
  const onOrBefore = datetime ? { datetime: `../${datetime}T23:59:59Z` } : null;
  const before = onOrBefore ? await firstItem(record, href, get, onOrBefore) : undefined;
  const item = before ? before : await firstItem(record, href, get, {});
  const [start, end] = itemDays(item);
  const covered = !span && !!datetime && !!start && !!end && start <= datetime && datetime <= end;
  const inArea = bbox ? await firstItem(record, href, get, { bbox: bbox.join(","), ...(before && (span || covered) ? onOrBefore : null) }) : undefined;
  if (progress.skipped) return { available: false, reason: `The collection lists its items at an address ${NOT_ALLOWED}.` };
  if (progress.refused || progress.timedOut) return { available: false, reason: TRY_LATER };
  if (item === null) return { available: false, reason: "The collection lists no items, so there is nothing to draw." };
  const drawn = span
    ? periodicDay(datetime, datetime ? before : item, span)
    : covered || !listed.length
      ? datetime
      : nearestDay(listed as [string, ...string[]], datetime ?? (listed.at(-1) as string));
  const collectionBox = corners(list(field(field(record.extent, "spatial"), "bbox"))[0]);
  const itemBox = corners(field(item, "bbox"));
  const searchable = !!linkTo(record, "items", href);
  const areaNote =
    inArea === null ? [NO_DATA_THERE] : bbox && !searchable ? ["This catalog cannot be searched by area, so the file shown may lie elsewhere."] : [];
  if (fromFile) {
    const fileItem = inArea || item;
    if (!isRecord(fileItem)) return { available: false, reason: "The collection links no item this server can read, so there is no file to draw." };
    const fileBox = corners(field(fileItem, "bbox"));
    // Web maps stop short of the poles: https://en.wikipedia.org/wiki/Web_Mercator_projection
    if (fileBox && (fileBox[1] > 85.05 || fileBox[3] < -85.05)) {
      return {
        available: false,
        reason: `The file found lies near a pole, outside what the map shows.${bbox || !searchable ? "" : " Give an area to draw a file there."}`,
      };
    }
    const file = await fileTiles(fileItem, linkTo(fileItem, "self", href) ?? href, tiler);
    if (typeof file === "string") return { available: false, reason: file };
    const props = field(fileItem, "properties");
    const shown = dateOf(field(props, "datetime")) ?? dateOf(field(props, "start_datetime")) ?? drawn;
    if (!shown) return { available: false, reason: "The collection gives no dates to preview." };
    return {
      available: true,
      tiles: file.tiles,
      datetime: shown,
      dates: [],
      span: null,
      bounds: fileBox,
      dashed: true,
      range: file.range,
      colormap: file.colormap,
      item: plain(field(fileItem, "id"), 100) || null,
      notes: [dayNote(datetime, shown), ...file.notes, ...areaNote].filter((n) => typeof n === "string"),
    };
  }
  if (!drawn) return { available: false, reason: "The collection gives no dates to preview." };
  const search = await registerSearch(tiler, id, `${drawn}T00:00:00Z/${drawn}T23:59:59Z`);
  if (!search) return { available: false, reason: "The shared tiler is busy or did not answer in time. Try again in a few minutes." };
  const params = renderParams(render as Record<string, unknown>);
  const range = list(field(render, "rescale")).flat().slice(0, 2);
  const colormap = str(field(render, "colormap_name"));
  const dashed = !!collectionBox && !!itemBox && !contains(widened(collectionBox), itemBox);
  const notes = [
    dayNote(datetime, drawn),
    covered && start !== end && `The map shows item ${plain(field(item, "id"), 100) || "unnamed"}, which covers ${start} to ${end}.`,
    dashed && "The catalog's area for this collection does not hold its items, so the map uses the first item's area, shown dashed.",
    ...areaNote,
  ].filter((n) => typeof n === "string");
  return {
    available: true,
    tiles: `${tiler}/searches/${search}/tiles/WebMercatorQuad/{z}/{x}/{y}?${params}`,
    datetime: drawn,
    dates: span || !listed.length ? [] : [...new Set([...listed, ...[start, end].filter((d) => d !== null)])].sort(),
    span: span && [span[0], drawn > span[1] ? drawn : span[1]],
    bounds: dashed ? itemBox : collectionBox,
    dashed,
    range: range.length === 2 && range.every(Number.isFinite) ? (range as number[]) : null,
    colormap: /^[\w-]{1,40}$/.test(colormap) ? colormap : null,
    item: span || covered ? plain(field(datetime ? before : item, "id"), 100) || null : null,
    notes,
  };
}

const PREVIEW_TTL_MS = 60 * 60 * 1000;
const MAX_PREVIEWS = 500;
const previews = new Map<string, { until: number; reply: Promise<Preview> }>();

export function previewFor(...args: Parameters<typeof readPreview>): Promise<Preview> {
  const key = JSON.stringify(args);
  const held = previews.get(key);
  if (held && Date.now() < held.until) return held.reply;
  previews.delete(key);
  if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value ?? "");
  const reply = readPreview(...args);
  previews.set(key, { until: Infinity, reply });
  reply.then(
    (done) => previews.get(key)?.reply === reply && previews.set(key, { until: Date.now() + (done.available ? PREVIEW_TTL_MS : BUSY_MS), reply }),
    () => previews.get(key)?.reply === reply && previews.delete(key),
  );
  return reply;
}
