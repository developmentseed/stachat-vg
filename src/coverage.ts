import { itemDays, TRY_LATER } from "./preview.ts";
import { getJson, linkTo } from "./stac.ts";
import { BUSY_MS, field, NOT_ALLOWED } from "./summaries.ts";

const MAX_ITEMS = 10_000;
const MAX_PAGES = 20;
const SCAN_MS = 30_000;
const SHOWN_GAPS = 5;
// The STAC API fields extension: https://github.com/stac-api-extensions/fields
const FIELDS = "id,properties.datetime,properties.start_datetime,properties.end_datetime,-geometry,-assets,-links,-bbox";

type Gap = { after: string; before: string; days: number };
export type Coverage = {
  items: number;
  dates: number;
  first: string;
  last: string;
  cadence: string | null;
  gaps: number;
  longest: Gap[];
  perDay: Record<string, number>;
  capped: boolean;
};

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

function cadenceOf(step: number): string {
  if (step === 1) return "daily";
  if (step === 7) return "weekly";
  if (step >= 28 && step <= 31) return "monthly";
  if (step >= 365 && step <= 366) return "yearly";
  return `every ${step} days`;
}

export function coverageOf(starts: string[], capped: boolean): Coverage | null {
  if (!starts.length) return null;
  const perDay: Record<string, number> = {};
  for (const d of starts) perDay[d] = (perDay[d] ?? 0) + 1;
  const days = Object.keys(perDay).sort();
  const steps = days.slice(1).map((d, i) => ({ after: days[i], before: d, days: daysBetween(days[i], d) }));
  const step = steps.map((s) => s.days).sort((a, b) => a - b)[Math.floor(steps.length / 2)];
  const gaps = step ? steps.filter((s) => s.days > step * 1.5) : [];
  return {
    items: starts.length,
    dates: days.length,
    first: days[0],
    last: days.at(-1) as string,
    cadence: step ? cadenceOf(step) : null,
    gaps: gaps.length,
    longest: [...gaps].sort((a, b) => b.days - a.days).slice(0, SHOWN_GAPS),
    perDay,
    capped,
  };
}

export function coverageText(c: Coverage): string {
  const span = c.dates === 1 ? `on one date, ${c.first}` : `on ${c.dates} dates from ${c.first} to ${c.last}`;
  const gap = c.longest[0];
  return [
    `${c.items} ${c.items === 1 ? "item" : "items"} ${span}${c.cadence ? `, ${c.cadence}` : ""}.`,
    gap && `${c.gaps} ${c.gaps === 1 ? "gap" : "gaps"}, the longest ${gap.days} days between ${gap.after} and ${gap.before}.`,
    c.capped && `Only the first ${c.items} items were read.`,
  ]
    .filter(Boolean)
    .join(" ");
}

async function readCoverage(catalog: string, href: string): Promise<Coverage | string> {
  const deadline = Date.now() + SCAN_MS;
  const progress = { refused: false, timedOut: false, skipped: false };
  const get = (url: string) => getJson(url, catalog, progress, Math.max(deadline - Date.now(), 1));
  const record = await get(href);
  if (!record) return progress.skipped ? `The catalog keeps this collection at an address ${NOT_ALLOWED}.` : TRY_LATER;
  const items = linkTo(record, "items", href);
  if (!items) return "The catalog cannot list this collection's items, so its dates are unknown.";
  const first = new URL(items);
  first.searchParams.set("limit", "1000");
  first.searchParams.set("fields", FIELDS);
  // An API without the fields extension may refuse the parameter, so it is asked again without it.
  let page = await get(first.href);
  if (!page && !progress.refused && !progress.timedOut && !progress.skipped) {
    first.searchParams.delete("fields");
    page = await get(first.href);
  }
  const starts: string[] = [];
  let url: string | null = first.href;
  for (let pages = 1; page && url; pages++) {
    const features = field(page, "features");
    for (const item of Array.isArray(features) ? features : []) {
      const [start] = itemDays(item);
      if (start) starts.push(start);
    }
    url = Array.isArray(features) && features.length ? linkTo(page, "next", url) : null;
    page = url && pages < MAX_PAGES && starts.length < MAX_ITEMS ? await get(url) : null;
  }
  if (progress.skipped && !starts.length) return `The collection lists its items at an address ${NOT_ALLOWED}.`;
  if ((progress.refused || progress.timedOut) && !starts.length) return TRY_LATER;
  return coverageOf(starts, url !== null) ?? "The collection lists no dated items.";
}

const COVERAGE_TTL_MS = 60 * 60 * 1000;
const MAX_COVERAGES = 200;
const coverages = new Map<string, { until: number; reply: Promise<Coverage | string> }>();

export function coverageFor(catalog: string, href: string): Promise<Coverage | string> {
  const key = JSON.stringify([catalog, href]);
  const held = coverages.get(key);
  if (held && Date.now() < held.until) return held.reply;
  coverages.delete(key);
  if (coverages.size >= MAX_COVERAGES) coverages.delete(coverages.keys().next().value ?? "");
  const reply = readCoverage(catalog, href);
  coverages.set(key, { until: Infinity, reply });
  reply.then(
    (done) => coverages.get(key)?.reply === reply && coverages.set(key, { until: Date.now() + (typeof done === "string" ? BUSY_MS : COVERAGE_TTL_MS), reply }),
    () => coverages.get(key)?.reply === reply && coverages.delete(key),
  );
  return reply;
}
