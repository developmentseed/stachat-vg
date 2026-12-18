import { itemDays, TRY_LATER } from "./preview.ts";
import { cached } from "./request.ts";
import { getJson, linkTo } from "./stac.ts";
import { BUSY_MS, field, NOT_ALLOWED } from "./summaries.ts";

const MAX_ITEMS = 10_000;
const MAX_PAGES = 20;
const SCAN_MS = 30_000;
// The STAC API fields extension: https://github.com/stac-api-extensions/fields
const FIELDS = "id,properties.datetime,properties.start_datetime,properties.end_datetime,-geometry,-assets,-links,-bbox";

type Gap = { after: string; before: string; days: number };
type Coverage = {
  items: number;
  dates: number;
  first: string;
  last: string;
  cadence: string | null;
  gaps: number;
  longest: Gap | null;
  perDay: Record<string, number>;
  capped: boolean;
  stopped: boolean;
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

export function coverageOf(starts: string[], { capped = false, stopped = false } = {}): Coverage | null {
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
    longest: gaps.reduce<Gap | null>((most, g) => (!most || g.days > most.days ? g : most), null),
    perDay,
    capped,
    stopped,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function coverageText(c: Coverage): string {
  const span = c.dates === 1 ? `on one date, ${c.first}` : `on ${c.dates} dates from ${c.first} to ${c.last}`;
  const gap = c.longest;
  return [
    `${plural(c.items, "item")} ${span}${c.cadence ? `, ${c.cadence}` : ""}.`,
    gap && `${plural(c.gaps, "gap")}, the longest ${gap.days} days between ${gap.after} and ${gap.before}.`,
    c.capped && `Only the first ${plural(c.items, "item")} were read.`,
    c.stopped && `The catalog stopped answering after ${plural(c.items, "item")}, so later dates may be missing.`,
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
  let capped = false;
  for (let pages = 1; page && url; pages++) {
    const features = field(page, "features");
    for (const item of Array.isArray(features) ? features : []) {
      const [start] = itemDays(item);
      if (start) starts.push(start);
    }
    url = Array.isArray(features) && features.length ? linkTo(page, "next", url) : null;
    capped = !!url && (pages >= MAX_PAGES || starts.length >= MAX_ITEMS);
    page = url && !capped ? await get(url) : null;
  }
  if (progress.skipped && !starts.length) return `The collection lists its items at an address ${NOT_ALLOWED}.`;
  if ((progress.refused || progress.timedOut) && !starts.length) return TRY_LATER;
  return coverageOf(starts, { capped, stopped: url !== null && !capped }) ?? "The collection lists no dated items.";
}

const COVERAGE_TTL_MS = 60 * 60 * 1000;
const MAX_COVERAGES = 200;
const coverages = cached(readCoverage, (done) => (typeof done === "string" || done.stopped ? BUSY_MS : COVERAGE_TTL_MS), MAX_COVERAGES);

export const coverageFor = coverages.get;
export const coverageIfRead = coverages.peek;
