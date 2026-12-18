import { z } from "zod";

export const Coverage = z.object({
  items: z.number(),
  dates: z.number(),
  first: z.string(),
  last: z.string(),
  cadence: z.string().nullable(),
  gaps: z.number(),
  longest: z.array(z.object({ after: z.string(), before: z.string(), days: z.number() })),
  perDay: z.record(z.string(), z.number()),
  capped: z.boolean(),
});
type Coverage = z.infer<typeof Coverage>;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

type Bar = { key: string; label: string; count: number };

function barsFor(c: Coverage, year?: string, month?: string): Bar[] {
  const prefix = month ? `${year}-${month}` : (year ?? "");
  const sum = (start: string) => Object.entries(c.perDay).reduce((n, [d, k]) => (d.startsWith(start) ? n + k : n), 0);
  if (year && month) {
    const days = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
    return Array.from({ length: days }, (_, i) => ({ key: pad(i + 1), label: `${MONTHS[Number(month) - 1]} ${i + 1}, ${year}`, count: sum(`${prefix}-${pad(i + 1)}`) }));
  }
  if (year) return MONTHS.map((name, i) => ({ key: pad(i + 1), label: `${name} ${year}`, count: sum(`${prefix}-${pad(i + 1)}`) }));
  const from = Number(c.first.slice(0, 4));
  const to = Number(c.last.slice(0, 4));
  return Array.from({ length: to - from + 1 }, (_, i) => ({ key: String(from + i), label: String(from + i), count: sum(String(from + i)) }));
}

const make = (tag: string, text = "", className = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
};

function chart(c: Coverage, onDay: (day: string) => void, year?: string, month?: string): HTMLElement {
  const figure = make("figure", "", "when-chart");
  const bars = barsFor(c, year, month);
  const most = Math.max(...bars.map((b) => b.count), 1);
  const redraw = (y?: string, m?: string) => {
    const next = chart(c, onDay, y, m);
    figure.replaceWith(next);
    next.querySelector("button")?.focus();
  };
  const crumbs = make("p", "", "crumbs");
  const crumb = (text: string, onClick?: () => void) => {
    if (crumbs.childElementCount) crumbs.append(" › ");
    if (!onClick) return crumbs.append(make("span", text));
    const link = make("button", text, "link") as HTMLButtonElement;
    link.type = "button";
    link.addEventListener("click", onClick);
    crumbs.append(link);
  };
  const oneYear = c.first.slice(0, 4) === c.last.slice(0, 4);
  if (!oneYear) crumb("All years", year ? () => redraw() : undefined);
  if (year) crumb(year, month ? () => redraw(year) : undefined);
  if (month) crumb(MONTHS[Number(month) - 1]);
  const row = make("div", "", "bars");
  for (const bar of bars) {
    const element = make(bar.count ? "button" : "span", "", bar.count ? "bar" : "bar empty");
    element.style.setProperty("--height", `${(bar.count / most) * 100}%`);
    element.title = `${bar.label}: ${plural(bar.count, "item")}${month ? ". Compare with this day" : ""}`;
    element.setAttribute("aria-label", element.title);
    if (!bar.count) element.setAttribute("aria-hidden", "true");
    else {
      (element as HTMLButtonElement).type = "button";
      element.addEventListener("click", () => (month ? onDay(`${year}-${month}-${bar.key}`) : year ? redraw(year, bar.key) : redraw(bar.key)));
    }
    row.append(element);
  }
  const ticks = make("p", "", "ticks");
  ticks.append(make("span", bars[0].label), make("span", bars.at(-1)?.label ?? ""));
  const hint = make("p", month ? "Pick a day to compare the map with it." : "Pick a bar to see its days.", "hint");
  figure.append(...(crumbs.childElementCount ? [crumbs] : []), row, ticks, hint);
  return figure;
}

export function when(c: Coverage, onDay: (day: string) => void): HTMLElement[] {
  const span = c.dates === 1 ? `One date, ${c.first}` : `${c.dates} dates, ${c.first} to ${c.last}`;
  const lines = [
    `${span}${c.cadence ? `, ${c.cadence}` : ""}. ${plural(c.items, "item")}.`,
    c.gaps ? `${plural(c.gaps, "gap")}. Longest: ${c.longest.map((g) => `${g.days} days after ${g.after}`).join("; ")}.` : "",
    c.capped ? `Only the first ${c.items} items were read.` : "",
  ].filter(Boolean);
  const single = c.first.slice(0, 7) === c.last.slice(0, 7);
  const oneYear = c.first.slice(0, 4) === c.last.slice(0, 4);
  const start = single ? chart(c, onDay, c.first.slice(0, 4), c.first.slice(5, 7)) : oneYear ? chart(c, onDay, c.first.slice(0, 4)) : chart(c, onDay);
  return [make("h3", "When"), ...lines.map((l) => make("p", l, "hint")), start];
}
