import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { z } from "zod";
import "./view.css";

const Catalog = z.object({ url: z.string(), title: z.string() });
const Listing = z.object({
  catalog: Catalog,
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
const ViewData = Listing.extend({ session: z.string(), collection: z.string().optional(), version: z.number() });
const Update = z.object({
  catalog: Catalog,
  collection: z.string().optional(),
  chose: z.boolean().optional(),
  datetime: z.string().optional(),
  bbox: z.array(z.number()).optional(),
});
type Update = z.infer<typeof Update>;
const Polled = z.object({ updates: z.array(z.object({ version: z.number(), update: z.unknown() })) });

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

const el = (id: string) => document.getElementById(id) as HTMLElement;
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

const map = L.map("map").setView([20, 0], 1);
const WORLD = L.latLngBounds([-90, -180], [90, 180]);
// Without bounds Leaflet asks for tiles past the antimeridian, which Esri draws as "Map data not yet available".
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
  attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors",
  maxZoom: 16,
  noWrap: true,
  bounds: WORLD,
}).addTo(map);
new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
const outline = L.rectangle(L.latLngBounds([0, 0], [0, 0]), { color: "#d1242f", weight: 3, fill: false, interactive: false });

let tiles: L.TileLayer | undefined;
let previews = 0;
let wanted: { datetime?: string; bbox?: number[] } = {};
let session = "";
let view: Listing | undefined;
let pickedId = "";
let reportsInOrder: Promise<CallToolResult | null> = Promise.resolve(null);
let follows = 0;
let applied = 0;
let active = Date.now();
let wake = () => {};
const rows = new Map<string, HTMLButtonElement>();
const pickHint = el("picked").textContent;

function boundsOf(bbox: number[] | null | undefined) {
  const [w, s, e, n] = bbox ?? [];
  if (bbox?.length !== 4 || !(w >= -180 && e <= 180 && s >= -90 && n <= 90 && w < e && s < n)) return undefined;
  return L.latLngBounds([s, w], [n, e]);
}

function showOutline(bbox: number[] | null, dashed = false, zoom = true) {
  const bounds = boundsOf(bbox);
  if (!bounds) return void outline.remove();
  outline.setBounds(bounds).setStyle({ dashArray: dashed ? "8 6" : "" }).addTo(map);
  if (zoom) fit(bounds);
}

const fit = (bounds: L.LatLngBounds) => map.fitBounds(bounds, { padding: [40, 40], maxZoom: 8 });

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

function clearPreview() {
  previews++;
  tiles?.remove();
  tiles = undefined;
  el("preview").replaceChildren();
}

const num = (n: number) => (Math.abs(n) >= 1e5 ? n.toExponential(1) : String(n));

async function preview(c: Collection) {
  const refocus = el("preview").contains(document.activeElement);
  clearPreview();
  const asked = previews;
  el("preview").replaceChildren(node("p", "Loading the map…", "hint"));
  const result = await app.callServerTool({ name: "preview_collection", arguments: { session, id: c.id, ...wanted } }).catch(() => null);
  if (asked !== previews) return;
  const p = Preview.safeParse(result?.structuredContent).data;
  if (!p?.available || !p.tiles.startsWith(TILER)) {
    const why = p?.available ? "The map address is not on the expected tiler, so nothing is drawn." : (p?.reason ?? "Could not load the map.");
    return void el("preview").replaceChildren(node("p", why, "hint"));
  }
  const bounds = boundsOf(p.bounds);
  tiles = L.tileLayer(p.tiles, { bounds: bounds ?? WORLD, noWrap: true, maxZoom: 16, opacity: 0.85 }).addTo(map);
  if (bounds) showOutline(p.bounds, p.dashed, p.dashed && !wanted.bbox);
  const day = document.createElement("input");
  day.type = "date";
  day.value = p.datetime;
  const [first, last] = p.span ?? [p.dates[0], p.dates.at(-1)];
  day.min = first ?? "";
  day.max = last ?? "";
  let typing: ReturnType<typeof setTimeout> | undefined;
  // Chromium fires change on every keystroke that leaves a valid date, so a typed year would redraw once per digit.
  day.addEventListener("change", () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      if (!day.isConnected || !day.value) return;
      wanted.datetime = day.value;
      void preview(c);
    }, 600);
  });
  const label = node("label", "Day ", "day");
  label.append(day);
  const parts: HTMLElement[] = [label];
  if (p.colormap && p.range) {
    const scale = document.createElement("img");
    scale.src = `${TILER}colorMaps/${encodeURIComponent(p.colormap)}?format=png&width=160&height=8`;
    scale.alt = `Colour scale ${p.colormap}`;
    const legend = node("p", "", "legend");
    legend.append(num(p.range[0]), scale, num(p.range[1]));
    parts.push(legend);
  }
  el("preview").replaceChildren(...parts, ...p.notes.map((n) => node("p", n, "hint")));
  if (refocus) day.focus();
}

async function pick(c: Collection, byChat = false) {
  if (!view) return;
  pickedId = c.id;
  for (const [id, row] of rows) row.setAttribute("aria-pressed", String(id === c.id));
  showOutline(c.bbox);
  el("list").hidden = true;
  el("detail").hidden = false;
  el("card-title").textContent = c.title;
  el("card").replaceChildren(node("p", "Loading details…", "hint"));
  void app
    .callServerTool({ name: "describe_collection", arguments: { session, id: c.id } })
    .catch(() => null)
    .then((result) => pickedId === c.id && showDetail(c, result));
  void preview(c);
  if (byChat) return;
  el("detail").focus();
  el("picked").textContent = `Picked ${c.title}. Saving it for the chat…`;
  const saved = await report(c.id);
  if (pickedId !== c.id) return;
  el("picked").textContent =
    saved && !saved.isError
      ? `Picked ${c.title}. The chat can see it now.`
      : `Picked ${c.title}, but the chat cannot see it. Saving failed.`;
}

const report = (collection?: string) =>
  (reportsInOrder = reportsInOrder.then(() =>
    app.callServerTool({ name: "report_selection", arguments: { session, collection } }).catch(() => null),
  ));

el("back").addEventListener("click", () => {
  clearPreview();
  el("detail").hidden = true;
  el("list").hidden = false;
  rows.get(pickedId)?.focus();
  pickedId = "";
  el("picked").textContent = pickHint;
  void report();
});

function row(c: Collection) {
  const item = document.createElement("li");
  const choose = button("", () => void pick(c));
  choose.title = c.id;
  choose.setAttribute("aria-pressed", "false");
  choose.append(node("span", c.title), node("span", dates(c)));
  rows.set(c.id, choose);
  item.append(choose);
  return item;
}

function showList(listing: Listing) {
  view = listing;
  rows.clear();
  pickedId = "";
  wanted = {};
  clearPreview();
  outline.remove();
  el("detail").hidden = true;
  el("list").hidden = false;
  el("picked").textContent = pickHint;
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
}

async function apply({ catalog, collection, chose, datetime, bbox }: Update) {
  let shown = view;
  if (!shown) return;
  const switched = catalog.url !== shown.catalog.url;
  if (switched) {
    const result = await app.callServerTool({ name: "list_collections", arguments: { session } }).catch(() => null);
    if (view !== shown) return;
    const listing = Listing.safeParse(result?.structuredContent).data;
    if (listing?.catalog.url !== catalog.url) {
      el("picked").textContent = `The chat switched to ${catalog.title}, but its list did not load. This is still ${shown.catalog.title}.`;
      return;
    }
    shown = listing;
    showList(shown);
  }
  if (datetime) wanted.datetime = datetime;
  if (bbox) wanted.bbox = bbox;
  const c = shown.collections.find((x) => x.id === collection);
  const open = el("detail").hidden ? undefined : shown.collections.find((x) => x.id === pickedId);
  if (c && chose) void pick(c, true);
  else if (open && (datetime || bbox)) void preview(open);
  const bounds = boundsOf(bbox);
  if (bounds) fit(bounds);
  const changes = [
    switched && `switched to ${catalog.title}`,
    chose && `chose ${c?.title ?? `${collection}, which is not in this list`}`,
    datetime && `set the day to ${datetime}`,
    bounds && "moved the map",
  ].filter(Boolean);
  if (changes.length) el("picked").textContent = `The chat ${changes.join(", ")}.`;
}

const IDLE_MS = 600_000;
const isIdle = () => Date.now() - active > IDLE_MS;

async function follow() {
  const current = ++follows;
  let reported = -1;
  let away = false;
  const poll = (args: { seen?: number; away?: boolean }) =>
    app.callServerTool({ name: "poll_view", arguments: { session, ...args } }).catch(() => null);
  while (current === follows) {
    el("paused").hidden = !isIdle();
    if (document.hidden || isIdle()) {
      if (!away) await poll({ seen: applied, away: true });
      if (current !== follows) return;
      away = true;
    } else {
      const seen = applied;
      const result = await poll(away || seen !== reported ? { seen } : {});
      if (current !== follows) return;
      const polled = result?.isError ? undefined : Polled.safeParse(result?.structuredContent).data;
      el("following").hidden = !!polled;
      if (result?.isError) return;
      if (polled) {
        reported = seen;
        away = false;
      }
      const fresh = polled?.updates.filter(({ version }) => version > applied) ?? [];
      for (const { version, update } of fresh) {
        const parsed = Update.safeParse(update);
        if (parsed.success) await apply(parsed.data).catch(console.error);
        else console.error(parsed.error);
        if (current !== follows) return;
        applied = version;
        active = Date.now();
      }
      if (fresh.length) continue;
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, 2_000);
    });
  }
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) active = Date.now();
  wake();
});
for (const type of ["pointerdown", "pointermove", "keydown"]) {
  document.addEventListener(type, () => {
    const paused = isIdle();
    active = Date.now();
    if (paused) wake();
  });
}

const app = new App({ name: "stachat view", version: "0.0.0" });
app.ontoolresult = (result) => {
  const parsed = ViewData.safeParse(result.structuredContent);
  if (!parsed.success) {
    el("title").textContent = "The host did not pass a catalog to show.";
    return;
  }
  session = parsed.data.session;
  applied = parsed.data.version;
  active = Date.now();
  showList(parsed.data);
  void follow();
  if (parsed.data.collection) void apply({ catalog: parsed.data.catalog, collection: parsed.data.collection, chose: true });
};
app.onerror = console.error;
void app.connect();
