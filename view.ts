import { App } from "@modelcontextprotocol/ext-apps";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { z } from "zod";
import "./view.css";

const ViewData = z.object({
  catalog: z.object({ title: z.string() }),
  collections: z.array(z.object({ id: z.string(), title: z.string(), start: z.string().nullable(), end: z.string().nullable() })),
});
type Collection = z.infer<typeof ViewData>["collections"][number];

const el = (id: string) => document.getElementById(id) as HTMLElement;
const span = (text: string) => {
  const node = document.createElement("span");
  node.textContent = text;
  return node;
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

function row(c: Collection) {
  const item = document.createElement("li");
  item.title = c.id;
  item.append(span(c.title), span(c.start ? `${c.start} to ${c.end ?? "now"}` : "No dates"));
  return item;
}

const app = new App({ name: "stachat view", version: "0.0.0" });
app.ontoolresult = (result) => {
  const view = ViewData.safeParse(result.structuredContent);
  if (!view.success) {
    el("title").textContent = "The host did not pass a catalog to show.";
    return;
  }
  const { catalog, collections } = view.data;
  el("title").textContent = catalog.title;
  el("counts").textContent = `${collections.length} collections`;
  el("list").replaceChildren(...[...collections].sort((a, b) => a.title.localeCompare(b.title)).map(row));
};
app.onerror = console.error;
void app.connect();
