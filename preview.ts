import { getJson, isRecord, linkTo } from "./stac.ts";
import { corners, day, field, list, NOT_ALLOWED, SLOW_DOWN, str } from "./summaries.ts";

const VEDA_TILER = "https://openveda.cloud/api/raster";
const RENDER_KEYS = new Set(["assets", "expression", "rescale", "colormap_name", "colormap", "bidx", "nodata", "resampling", "color_formula"]);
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

export function periodicDay(wanted: string | undefined, lastItem: unknown, [from, to]: [string, string]): string {
  const props = field(lastItem, "properties");
  const at = field(props, "datetime");
  const start = dateOf(field(props, "start_datetime")) ?? dateOf(at);
  const end = dateOf(field(props, "end_datetime")) ?? dateOf(at);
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
  if (!page) return undefined;
  const url = new URL(page);
  url.searchParams.set("limit", "1");
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const features = field(await get(url.href), "features");
  return Array.isArray(features) ? (features[0] ?? null) : undefined;
}

export async function previewFor(
  catalog: string,
  href: string,
  id: string,
  datetime?: string,
  bbox?: number[],
  tiler = VEDA_TILER,
): Promise<Preview> {
  const progress = { refused: false, timedOut: false, skipped: false };
  const get = (url: string) => getJson(url, catalog, progress);
  const record = await get(href);
  if (progress.skipped) return { available: false, reason: `The catalog keeps this collection at an address ${NOT_ALLOWED}.` };
  if (!record || record.id !== id) {
    return { available: false, reason: progress.refused || progress.timedOut ? SLOW_DOWN : "The catalog did not return this collection." };
  }
  const renders = isRecord(record.renders) ? record.renders : {};
  const render = renders.dashboard ?? Object.values(renders)[0];
  if (!isRecord(render)) return { available: false, reason: "The catalog gives no display settings for this collection, so the tiler cannot colour it." };
  const listed = [...new Set(list(field(record.summaries, "datetime")).map(dateOf).filter((d) => d !== null))].sort().slice(-500);
  const [from, to] = list(list(field(field(record.extent, "temporal"), "interval"))[0]).map(dateOf);
  const span: [string, string] | null =
    record["dashboard:is_periodic"] !== false && from ? [from, to ?? new Date().toISOString().slice(0, 10)] : null;
  const before = span && datetime ? await firstItem(record, href, get, { datetime: `../${datetime}T23:59:59Z` }) : undefined;
  const item = before ? before : await firstItem(record, href, get, {});
  if (progress.skipped) return { available: false, reason: `The collection lists its items at an address ${NOT_ALLOWED}.` };
  if (progress.refused || progress.timedOut) return { available: false, reason: SLOW_DOWN };
  if (item === null) return { available: false, reason: "The collection lists no items, so there is nothing to draw." };
  const drawn = span
    ? periodicDay(datetime, datetime ? before : item, span)
    : listed.length
      ? nearestDay(listed as [string, ...string[]], datetime ?? (listed.at(-1) as string))
      : datetime;
  if (!drawn) return { available: false, reason: "The collection gives no dates to preview." };
  const params = renderParams(render);
  params.set("datetime", `${drawn}T00:00:00Z/${drawn}T23:59:59Z`);
  const range = list(render.rescale).flat().slice(0, 2);
  const colormap = str(render.colormap_name);
  const collectionBox = corners(list(field(field(record.extent, "spatial"), "bbox"))[0]);
  const itemBox = corners(field(item, "bbox"));
  const dashed = !!collectionBox && !!itemBox && !contains(widened(collectionBox), itemBox);
  const inArea = bbox ? await firstItem(record, href, get, { bbox: bbox.join(",") }) : undefined;
  const notes = [
    dayNote(datetime, drawn),
    dashed && "The catalog's area for this collection does not hold its items, so the map uses the first item's area, shown dashed.",
    inArea === null && NO_DATA_THERE,
  ].filter((n) => typeof n === "string");
  return {
    available: true,
    tiles: `${tiler}/collections/${encodeURIComponent(id)}/tiles/WebMercatorQuad/{z}/{x}/{y}?${params}`,
    datetime: drawn,
    dates: span ? [] : listed,
    span: span && [span[0], drawn > span[1] ? drawn : span[1]],
    bounds: dashed ? itemBox : collectionBox,
    dashed,
    range: range.length === 2 && range.every(Number.isFinite) ? (range as number[]) : null,
    colormap: /^[\w-]{1,40}$/.test(colormap) ? colormap : null,
    notes,
  };
}
