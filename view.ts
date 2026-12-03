import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { z } from "zod";
import "./view.css";

const ViewData = z.object({
  session: z.string(),
  catalog: z.object({ title: z.string() }),
  collections: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      bbox: z.array(z.number()).nullable(),
      start: z.string().nullable(),
      end: z.string().nullable(),
    }),
  ),
});
type View = z.infer<typeof ViewData>;
type Collection = View["collections"][number];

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
const errorText = (result: CallToolResult | null, fallback: string) => {
  const first = result?.content?.[0];
  return first?.type === "text" && first.text ? first.text.slice(0, 300) : fallback;
};

const map = L.map("map").setView([20, 0], 1);
// Without bounds Leaflet asks for tiles past the antimeridian, which Esri draws as "Map data not yet available".
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
  attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors",
  maxZoom: 16,
  noWrap: true,
  bounds: [
    [-90, -180],
    [90, 180],
  ],
}).addTo(map);
new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
const outline = L.rectangle(L.latLngBounds([0, 0], [0, 0]), { color: "#d1242f", weight: 3, fill: false, interactive: false });

let view: View | undefined;
let pickedId = "";
let reportsInOrder: Promise<CallToolResult | null> = Promise.resolve(null);
const rows = new Map<string, HTMLButtonElement>();

function showOutline(bbox: number[] | null) {
  const [w, s, e, n] = bbox ?? [];
  if (bbox?.length !== 4 || !(w >= -180 && e <= 180 && s >= -90 && n <= 90 && w < e && s < n)) return void outline.remove();
  const bounds = L.latLngBounds([s, w], [n, e]);
  outline.setBounds(bounds).addTo(map);
  map.fitBounds(bounds, { padding: [40, 40], maxZoom: 8 });
}

function facts(pairs: [string, string | null][]) {
  const list = document.createElement("dl");
  for (const [label, value] of pairs) if (value) list.append(node("dt", label), node("dd", value));
  return list;
}

function showDetail(c: Collection, result: CallToolResult | null) {
  const detail = Detail.safeParse(result?.structuredContent);
  if (result?.isError || !detail.success) {
    el("card").replaceChildren(facts([["Dates", dates(c)], ["Id", c.id]]), node("p", errorText(result, "Could not load the details."), "hint"));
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

async function pick(c: Collection) {
  if (!view) return;
  const { session, catalog } = view;
  pickedId = c.id;
  for (const [id, row] of rows) row.setAttribute("aria-pressed", String(id === c.id));
  showOutline(c.bbox);
  el("list").hidden = true;
  el("detail").hidden = false;
  el("card-title").textContent = c.title;
  el("card").replaceChildren(node("p", "Loading details…", "hint"));
  el("detail").focus();
  el("picked").textContent = `Picked ${c.title}. Saving it for the chat…`;
  const text = `In ${catalog.title.slice(0, 120)}, the user picked "${c.title.slice(0, 200)}" (collection id ${c.id.slice(0, 120)}), ${dates(c)}.`;
  void app
    .callServerTool({ name: "describe_collection", arguments: { session, id: c.id } })
    .catch(() => null)
    .then((result) => pickedId === c.id && showDetail(c, result));
  const saved = await (reportsInOrder = reportsInOrder.then(() => app.callServerTool({ name: "report_selection", arguments: { session, text } }).catch(() => null)));
  if (pickedId !== c.id) return;
  el("picked").textContent =
    saved && !saved.isError
      ? `Picked ${c.title}. The chat can see it now.`
      : `Picked ${c.title}, but the chat cannot see it. ${errorText(saved, "Saving failed.")}`;
}

el("back").addEventListener("click", () => {
  el("detail").hidden = true;
  el("list").hidden = false;
  rows.get(pickedId)?.focus();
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

const app = new App({ name: "stachat view", version: "0.0.0" });
app.ontoolresult = (result) => {
  const parsed = ViewData.safeParse(result.structuredContent);
  if (!parsed.success) {
    el("title").textContent = "The host did not pass a catalog to show.";
    return;
  }
  view = parsed.data;
  el("title").textContent = view.catalog.title;
  el("counts").textContent = `${view.collections.length} collections`;
  el("list").replaceChildren(...view.collections.sort((a, b) => a.title.localeCompare(b.title)).map(row));
};
app.onerror = console.error;
void app.connect();
