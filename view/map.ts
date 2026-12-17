import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MarkerClusterGroup } from "leaflet.markercluster";
import { cornersOf } from "./bbox.ts";

const map = L.map("map", { minZoom: 1 });
export const showWorld = () => map.setView([20, 0], 1, { animate: false });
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
const nowhere = L.latLngBounds([0, 0], [0, 0]);
const outline = L.rectangle(nowhere, { className: "selection", weight: 3, fill: false, interactive: false });
const hovered = L.rectangle(nowhere, { className: "hovered", weight: 2, fill: false, interactive: false });
const ring = L.circleMarker([0, 0], { className: "hovered", radius: 24, weight: 3, fill: false, interactive: false });
// The plugin's types are written for Leaflet 2: https://github.com/Leaflet/Leaflet.markercluster/blob/v2.0.0/package.json
const dots = new MarkerClusterGroup({
  maxClusterRadius: 30,
  showCoverageOnHover: false,
  iconCreateFunction: (cluster) => {
    const count = cluster.getChildCount();
    const size = count < 10 ? 24 : count < 50 ? 32 : 40;
    return L.divIcon({ html: `<span>${count}</span>`, className: "cluster", iconSize: [size, size] });
  },
}) as unknown as L.FeatureGroup;

let tiles: L.TileLayer | undefined;

export function showHovered(bbox: number[] | null, ringed = false) {
  const bounds = boundsOf(bbox);
  if (bounds) hovered.setBounds(bounds).addTo(map);
  else hovered.remove();
  if (bounds && ringed && isRegional(bounds)) ring.setLatLng(bounds.getCenter()).addTo(map);
  else ring.remove();
}

export function setDots<T extends { bbox: number[] | null; title: string }>(places: T[], onPick: (place: T) => void) {
  dots.clearLayers();
  for (const place of places) {
    const bounds = boundsOf(place.bbox);
    if (!bounds || !isRegional(bounds)) continue;
    const name = document.createElement("span");
    name.textContent = place.title;
    L.circleMarker(bounds.getCenter(), { className: "dot", radius: 6, weight: 1, fillOpacity: 1 })
      .bindTooltip(name)
      .on("click", () => onPick(place))
      .on("mouseover", () => showHovered(place.bbox))
      .on("mouseout", () => showHovered(null))
      .addTo(dots);
  }
}

export function showDots(visible: boolean) {
  if (visible) return void dots.addTo(map);
  dots.remove();
  showHovered(null);
}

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

// Leaflet starts an animated zoom on the next frame and a later move cannot cancel it, so two moves in one turn would end on the first: https://github.com/Leaflet/Leaflet/blob/v1.9.4/src/map/Map.js#L1676
export const fit = (bounds: L.LatLngBounds, maxZoom = 8) => map.fitBounds(bounds, { padding: [40, 40], maxZoom, animate: false });

const rightPane = map.createPane("right");
rightPane.style.zIndex = "250";
const swipe = document.createElement("div");
swipe.className = "swipe";
swipe.hidden = true;
const leftDay = swipe.appendChild(document.createElement("span"));
const rightDay = swipe.appendChild(document.createElement("span"));
const slider = swipe.appendChild(document.createElement("input"));
slider.type = "range";
L.DomEvent.disableClickPropagation(swipe);
map.getContainer().append(swipe);
let rightTiles: L.TileLayer | undefined;

function clip() {
  if (!tiles || !rightTiles) return;
  const size = map.getSize();
  const x = (size.x * Number(slider.value)) / 100;
  const [nw, divide, se] = [L.point(0, 0), L.point(x, size.y), size].map((p) => map.containerPointToLayerPoint(p));
  const box = (w: number, e: number) => `polygon(${w}px ${nw.y}px, ${e}px ${nw.y}px, ${e}px ${se.y}px, ${w}px ${se.y}px)`;
  tiles.getContainer()?.style.setProperty("clip-path", box(nw.x, divide.x));
  rightPane.style.clipPath = box(divide.x, se.x);
  map.getContainer().style.setProperty("--swipe-x", `${x}px`);
}
slider.addEventListener("input", clip);
map.on("move zoom resize", clip);

const tileLayer = (url: string, bounds: L.LatLngBounds | undefined, pane: string) =>
  L.tileLayer(url, { bounds: bounds && bounds.getEast() <= 180 ? bounds : undefined, maxZoom: 16, opacity: 0.85, pane })
    .on("tileloadstart", flatTile)
    .addTo(map);

export function showTiles(url: string, bounds: L.LatLngBounds | undefined, right?: { url: string; days: [string, string] }) {
  tiles = tileLayer(url, bounds, "tilePane");
  if (!right) return;
  rightTiles = tileLayer(right.url, bounds, "right");
  [leftDay.textContent, rightDay.textContent] = right.days;
  slider.setAttribute("aria-label", `Swipe between ${right.days[0]} on the left and ${right.days[1]} on the right`);
  swipe.hidden = false;
  clip();
}

export function clearTiles() {
  tiles?.remove();
  rightTiles?.remove();
  tiles = rightTiles = undefined;
  swipe.hidden = true;
}
