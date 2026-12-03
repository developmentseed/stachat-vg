import { day, field, str } from "./summaries.ts";

// A bbox with west past east crosses the antimeridian: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#spatial-extent-object
const eastOf = (w: number, e: number) => (w > e ? e + 360 : e);

// Some catalogs list a collection bbox in the wrong axis order, which puts it somewhere else.
export const contains = ([w, s, e, n]: number[], [iw, is, ie, inn]: number[]) => {
  const east = eastOf(w, e);
  const shift = iw < w ? 360 : 0;
  const holdsLongitudes = east - w >= 360 || (w <= iw + shift && eastOf(iw, ie) + shift <= east);
  return holdsLongitudes && s <= is && n >= inn && s < n;
};

// S3 refuses keys with an empty path segment, which some catalogs write as "//".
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
