import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { boundsOf, clearTiles, hideOutline, setDots, showDots, showHovered, showOutline, showTiles, showWorld } from "./map.ts";
import { app, report, session } from "./host.ts";
import { Coverage, when } from "./when.ts";

export const Listing = z.object({
  catalog: z.object({ url: z.string(), title: z.string() }),
  collections: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      bbox: z.array(z.number()).nullable(),
      start: z.string().nullable(),
      end: z.string().nullable(),
    }),
  ),
  overview: z.object({
    start: z.string().nullable(),
    end: z.string().nullable(),
    global: z.number(),
    regional: z.number(),
    unknown: z.number(),
    words: z.array(z.tuple([z.string(), z.number()])),
  }),
});
type Listing = z.infer<typeof Listing>;
type Collection = Listing["collections"][number];

const Detail = z.object({
  providers: z.array(z.object({ name: z.string(), roles: z.array(z.string()) })),
  license: z.string().nullable(),
  keywords: z.array(z.string()),
  cadence: z.string().nullable(),
  resolution: z.string().nullable(),
  measures: z.array(z.string()),
  description: z.string(),
  links: z.array(z.object({ label: z.string(), href: z.string() })),
});
const Preview = z.discriminatedUnion("available", [
  z.object({
    available: z.literal(true),
    tiles: z.string(),
    datetime: z.string(),
    dates: z.array(z.string()),
    span: z.array(z.string()).nullable(),
    bounds: z.array(z.number()).nullable(),
    dashed: z.boolean(),
    range: z.array(z.number()).nullable(),
    colormap: z.string().nullable(),
    notes: z.array(z.string()),
  }),
  z.object({ available: z.literal(false), reason: z.string() }),
]);
const TILER = "https://openveda.cloud/api/raster/";

export const el = (id: string) => document.getElementById(id) as HTMLElement;
const node = (tag: string, text: string, className = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
};
const button = (text: string, onClick: () => void) => {
  const element = node("button", text) as HTMLButtonElement;
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
};
const dates = (c: Collection) => (c.start ? `${c.start} to ${c.end ?? "now"}` : "No dates");
const isWebUrl = (href: string) => {
  try {
    return ["http:", "https:"].includes(new URL(href).protocol);
  } catch {
    return false;
  }
};

let previews = 0;
let drawn: string | undefined;
export let wanted: { datetime?: string; bbox?: number[]; compare?: string } = {};
export let view: Listing | undefined;
export let pickedId = "";
const rows = new Map<string, HTMLButtonElement>();
const pickHint = el("picked").textContent;

function facts(pairs: [string, string | null][]) {
  const list = document.createElement("dl");
  for (const [label, value] of pairs) if (value) list.append(node("dt", label), node("dd", value));
  return list;
}

function showDetail(c: Collection, result: CallToolResult | null) {
  const detail = Detail.safeParse(result?.structuredContent);
  if (result?.isError || !detail.success) {
    el("card").replaceChildren(facts([["Dates", dates(c)], ["Id", c.id]]), node("p", "Could not load the details.", "hint"));
    return;
  }
  const d = detail.data;
  const provider = d.providers.find((p) => p.roles.includes("producer")) ?? d.providers[0];
  const links = node("p", "", "links");
  links.append(...d.links.filter((l) => isWebUrl(l.href)).map((l) => button(l.label, () => void app.openLink({ url: l.href }))));
  el("card").replaceChildren(
    ...(provider ? [node("p", `By ${provider.name}`, "hint")] : []),
    facts([
      ["Dates", dates(c)],
      ["Id", c.id],
      ["Cadence", d.cadence],
      ["Resolution", d.resolution],
      ["License", d.license],
      ["Measures", d.measures.join(", ") || null],
    ]),
    ...(d.keywords.length ? [node("p", d.keywords.join(" · "), "hint")] : []),
    ...(d.description ? [node("p", d.description)] : []),
    ...(links.childElementCount ? [links] : []),
  );
}

function compareOn(c: Collection, day: string | null) {
  const shown = (document.getElementById("day") as HTMLInputElement | null)?.value || drawn || wanted.datetime;
  wanted.datetime = shown ?? day ?? undefined;
  wanted.compare = shown ? (day ?? undefined) : undefined;
  void preview(c);
  void report(c.id, wanted.datetime, wanted.compare ?? null);
}

function showWhen(c: Collection, result: CallToolResult | null) {
  const coverage = Coverage.safeParse(result?.structuredContent);
  const said = result?.content.find((part) => part.type === "text")?.text;
  if (result && !result.isError && coverage.success && said) return el("when").replaceChildren(...when(coverage.data, said, (day) => compareOn(c, day)));
  el("when").replaceChildren(node("h3", "When"), node("p", result?.isError && said ? said : "Could not read the dates.", "hint"));
}

function clearPreview() {
  previews++;
  clearTiles();
  el("preview").replaceChildren();
}

const num = (n: number) => (Math.abs(n) >= 1e5 ? n.toExponential(1) : String(n));

function withScaleOf(source: string, target: string) {
  const [path, query] = target.split("?");
  const params = new URLSearchParams(query);
  params.delete("rescale");
  for (const scale of new URLSearchParams(source.split("?")[1]).getAll("rescale")) params.append("rescale", scale);
  return `${path}?${params}`;
}

export async function preview(c: Collection) {
  const active = document.activeElement as HTMLElement | null;
  const refocus = active && el("preview").contains(active) ? (active.dataset.next ?? (active.id || "day")) : "";
  clearPreview();
  const asked = previews;
  el("preview").replaceChildren(node("p", "Loading the map…", "hint"));
  const { compare, ...main } = wanted;
  const draw = (datetime = main.datetime) =>
    app
      .callServerTool({ name: "preview_collection", arguments: { session, id: c.id, ...main, datetime } })
      .catch(() => null)
      .then((result) => Preview.safeParse(result?.structuredContent).data);
  const [p, q] = await Promise.all([draw(), compare ? draw(compare) : undefined]);
  if (asked !== previews) return;
  if (!p?.available || !p.tiles.startsWith(TILER)) {
    const why = p?.available ? "The map address is not on the expected tiler, so nothing is drawn." : (p?.reason ?? "Could not load the map.");
    return void el("preview").replaceChildren(node("p", why, "hint"));
  }
  drawn = p.datetime;
  const bounds = boundsOf(p.bounds);
  const swiped = q?.available && q.tiles.startsWith(TILER);
  const sides = [p, ...(swiped ? [{ ...q, tiles: withScaleOf(p.tiles, q.tiles) }] : [])].sort((a, b) => a.datetime.localeCompare(b.datetime));
  const [left, right] = sides;
  showTiles(left.tiles, bounds, right && { url: right.tiles, days: [left.datetime, right.datetime] });
  if (bounds) showOutline(p.bounds, p.dashed, p.dashed && !wanted.bbox);
  const [first, last] = p.span ?? [p.dates[0], p.dates.at(-1)];
  const dayInput = (id: string, text: string, value: string, onDay: (value: string) => void) => {
    const input = document.createElement("input");
    input.type = "date";
    input.id = id;
    input.value = value;
    input.min = first ?? "";
    input.max = last ?? "";
    let typing: ReturnType<typeof setTimeout> | undefined;
    // Chromium fires change on every keystroke that leaves a valid date, so a typed year would redraw once per digit.
    input.addEventListener("change", () => {
      clearTimeout(typing);
      typing = setTimeout(() => input.isConnected && input.value && onDay(input.value), 600);
    });
    const label = node("label", text, "day");
    label.append(input);
    return label;
  };
  const day = dayInput("day", "Day ", p.datetime, (value) => {
    wanted.datetime = value;
    void preview(c);
    void report(c.id, value);
  });
  const shownDay = () => (el("day") as HTMLInputElement).value || p.datetime;
  const compareWith = (value: string | null) => compareOn(c, value);
  const comparing = node("p", "", "compare");
  if (compare) {
    const end = button("End compare", () => compareWith(null));
    end.dataset.next = "compare-start";
    comparing.append(dayInput("compare-day", "Compare with ", q?.available ? q.datetime : compare, compareWith), end);
  } else {
    const start = button("Compare with another day", () => {
      const yearBefore = new Date(shownDay());
      yearBefore.setUTCFullYear(yearBefore.getUTCFullYear() - 1);
      compareWith(yearBefore.toISOString().slice(0, 10));
    });
    start.id = "compare-start";
    start.dataset.next = "compare-day";
    comparing.append(start);
  }
  const parts: HTMLElement[] = [day, comparing];
  if (p.colormap && p.range) {
    const scale = document.createElement("img");
    scale.src = `${TILER}colorMaps/${encodeURIComponent(p.colormap)}?format=png&width=160&height=8`;
    scale.alt = `Colour scale ${p.colormap}`;
    const legend = node("p", "", "legend");
    legend.append(num(p.range[0]), scale, num(p.range[1]));
    parts.push(legend);
  }
  const theirs = swiped ? q.notes.filter((n) => !p.notes.includes(n)).map((n) => `Compare day ${q.datetime}: ${n}`) : [];
  const notes = compare && !swiped ? [...p.notes, `Could not draw ${compare} to compare.${q?.available === false ? ` ${q.reason}` : ""}`] : [...p.notes, ...theirs];
  el("preview").replaceChildren(...parts, ...notes.map((n) => node("p", n, "hint")));
  if (refocus) (document.getElementById(refocus) ?? el("day")).focus();
}

export async function pick(c: Collection, byChat = false) {
  if (!view) return;
  pickedId = c.id;
  drawn = undefined;
  for (const [id, row] of rows) row.setAttribute("aria-pressed", String(id === c.id));
  showDots(false);
  showOutline(c.bbox);
  el("list").hidden = el("counts").hidden = true;
  el("detail").hidden = el("back").hidden = false;
  el("card-title").textContent = c.title;
  el("card").replaceChildren(node("p", "Loading details…", "hint"));
  el("when").replaceChildren(node("h3", "When"), node("p", "Reading the dates of its items…", "hint"));
  void app
    .callServerTool({ name: "describe_collection", arguments: { session, id: c.id } })
    .catch(() => null)
    .then((result) => pickedId === c.id && showDetail(c, result));
  void app
    .callServerTool({ name: "describe_dates", arguments: { session, id: c.id } })
    .catch(() => null)
    .then((result) => pickedId === c.id && showWhen(c, result));
  void preview(c);
  if (byChat) return;
  el("detail").focus();
  el("picked").textContent = `Picked ${c.title}. Saving it for the chat…`;
  const before = wanted.datetime;
  const saved = await report(c.id);
  if (pickedId !== c.id) return;
  const day = z.object({ datetime: z.string() }).safeParse(saved?.structuredContent).data?.datetime;
  if (day && wanted.datetime === before) wanted.datetime = day;
  el("picked").textContent =
    saved && !saved.isError
      ? `Picked ${c.title}. The chat can see it now.`
      : `Picked ${c.title}, but the chat cannot see it. Saving failed.`;
}

export function backToList() {
  clearPreview();
  hideOutline();
  showWorld();
  showDots(true);
  wanted = {};
  rows.get(pickedId)?.setAttribute("aria-pressed", "false");
  el("detail").hidden = el("back").hidden = true;
  el("list").hidden = el("counts").hidden = false;
  pickedId = "";
  el("picked").textContent = pickHint;
}

el("back").addEventListener("click", () => {
  const row = rows.get(pickedId);
  backToList();
  row?.focus();
  void report();
});
el("panel").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !el("back").hidden) el("back").click();
});

function row(c: Collection) {
  const item = document.createElement("li");
  const choose = button("", () => void pick(c));
  choose.title = c.id;
  choose.setAttribute("aria-pressed", "false");
  choose.append(node("span", c.title), node("span", dates(c)));
  choose.addEventListener("mouseenter", () => showHovered(c.bbox, true));
  choose.addEventListener("focus", () => choose.matches(":focus-visible") && showHovered(c.bbox, true));
  for (const leave of ["mouseleave", "blur"]) choose.addEventListener(leave, () => showHovered(null));
  rows.set(c.id, choose);
  item.append(choose);
  return item;
}

export function showList(listing: Listing) {
  view = listing;
  rows.clear();
  backToList();
  el("title").textContent = listing.catalog.title;
  el("counts").textContent = `${listing.collections.length} collections`;
  const { start, end, global, regional, unknown, words } = listing.overview;
  el("overview").textContent = [
    start ? `Dated ${start} to ${end ?? "now"}.` : "No dates.",
    `${global} global, ${regional} regional${unknown ? `, ${unknown} with no area` : ""}.`,
    words.length ? `Frequent title words: ${words.slice(0, 6).map(([w]) => w).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  el("list").replaceChildren(...listing.collections.sort((a, b) => a.title.localeCompare(b.title)).map(row));
  setDots(listing.collections, (c) => void pick(c));
}
