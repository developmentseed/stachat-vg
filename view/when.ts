import { z } from "zod";

export const Coverage = z.object({
  first: z.string(),
  last: z.string(),
  perDay: z.record(z.string(), z.number()),
});
type Coverage = z.infer<typeof Coverage>;
type Chart = { c: Coverage; oneYear: boolean; onDay: (day: string) => void };

const pad = (n: number) => String(n).padStart(2, "0");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const monthName = (year: string, month: string) =>
  new Date(Date.UTC(Number(year), Number(month) - 1)).toLocaleString("en", { month: "short", timeZone: "UTC" });

type Bar = { key: string; label: string; count: number };

function barsFor(c: Coverage, year?: string, month?: string): Bar[] {
  const sum = (start: string) => Object.entries(c.perDay).reduce((n, [d, k]) => (d.startsWith(start) ? n + k : n), 0);
  if (year && month) {
    const days = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
    const name = monthName(year, month);
    return Array.from({ length: days }, (_, i) => ({ key: pad(i + 1), label: `${name} ${i + 1}, ${year}`, count: sum(`${year}-${month}-${pad(i + 1)}`) }));
  }
  if (year) {
    return Array.from({ length: 12 }, (_, i) => ({ key: pad(i + 1), label: `${monthName(year, pad(i + 1))} ${year}`, count: sum(`${year}-${pad(i + 1)}`) }));
  }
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

function chart(at: Chart, year?: string, month?: string): HTMLElement {
  const figure = make("figure", "", "when-chart");
  const bars = barsFor(at.c, year, month);
  const most = Math.max(...bars.map((b) => b.count), 1);
  const redraw = (y?: string, m?: string) => {
    const next = chart(at, y, m);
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
  if (!at.oneYear) crumb("All years", year ? () => redraw() : undefined);
  if (year) crumb(year, month ? () => redraw(year) : undefined);
  if (year && month) crumb(monthName(year, month));
  const row = make("div", "", "bars");
  for (const bar of bars) {
    const element = make(bar.count ? "button" : "span", "", bar.count ? "bar" : "bar empty");
    element.style.setProperty("--height", `${(bar.count / most) * 100}%`);
    element.title = `${bar.label}: ${plural(bar.count, "item")}${month ? ". Compare with this day" : ""}`;
    element.setAttribute("aria-label", element.title);
    if (!bar.count) element.setAttribute("aria-hidden", "true");
    else {
      (element as HTMLButtonElement).type = "button";
      element.addEventListener("click", () => (month ? at.onDay(`${year}-${month}-${bar.key}`) : year ? redraw(year, bar.key) : redraw(bar.key)));
    }
    row.append(element);
  }
  const ticks = make("p", "", "ticks");
  ticks.append(make("span", bars[0].label), make("span", bars.at(-1)?.label ?? ""));
  const hint = make("p", month ? "Pick a day to compare the map with it." : "Pick a bar to see its days.", "hint");
  figure.append(...(crumbs.childElementCount ? [crumbs] : []), row, ticks, hint);
  return figure;
}

export function when(c: Coverage, text: string, onDay: (day: string) => void): HTMLElement[] {
  const at = { c, oneYear: c.first.slice(0, 4) === c.last.slice(0, 4), onDay };
  const year = c.first.slice(0, 4);
  const start = c.first.slice(0, 7) === c.last.slice(0, 7) ? chart(at, year, c.first.slice(5, 7)) : at.oneYear ? chart(at, year) : chart(at);
  return [make("h3", "When"), make("p", text, "hint"), start];
}
