import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { cornersOf } from "./bbox.ts";

const map = L.map("map", { minZoom: 1 });
export const showWorld = () => map.setView([20, 0], 1);
showWorld();
// A translate3d tile is its own compositor layer with antialiased edges that the tile overlap in view.css cannot close: https://github.com/Leaflet/Leaflet/pull/10471
const flatTile = ({ tile }: L.TileEvent) => {
  const { x, y } = L.DomUtil.getPosition(tile);
  tile.style.transform = `translate(${x}px, ${y}px)`;
};
L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
  attribution: "Esri, HERE, Garmin, © OpenStreetMap contributors",
  maxZoom: 16,
})
  .on("tileloadstart", flatTile)
  .addTo(map);
new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
const outline = L.rectangle(L.latLngBounds([0, 0], [0, 0]), { className: "selection", weight: 3, fill: false, interactive: false });

let tiles: L.TileLayer | undefined;

export function boundsOf(bbox: number[] | null | undefined) {
  const corners = cornersOf(bbox);
  return corners && L.latLngBounds(corners);
}

const isRegional = (bounds: L.LatLngBounds) => bounds.getEast() - bounds.getWest() < 350;

export function showOutline(bbox: number[] | null, dashed = false, zoom = true) {
  const bounds = boundsOf(bbox);
  if (!bounds) return void outline.remove();
  if (isRegional(bounds)) outline.setBounds(bounds).setStyle({ dashArray: dashed ? "8 6" : "" }).addTo(map);
  else outline.remove();
  if (zoom) fit(bounds);
}

export const hideOutline = () => void outline.remove();

export const fit = (bounds: L.LatLngBounds) => map.fitBounds(bounds, { padding: [40, 40], maxZoom: 8 });

export function showTiles(url: string, bounds: L.LatLngBounds | undefined) {
  const inOneWorld = bounds && bounds.getEast() <= 180;
  tiles = L.tileLayer(url, { bounds: inOneWorld ? bounds : undefined, maxZoom: 16, opacity: 0.85 })
    .on("tileloadstart", flatTile)
    .addTo(map);
}

export function clearTiles() {
  tiles?.remove();
  tiles = undefined;
}
