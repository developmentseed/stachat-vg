import assert from "node:assert/strict";
import http from "node:http";
import { contains, dayNote, nearestDay, overHttps, periodicDay, previewFor, singleSlashes } from "./preview.ts";
import { NOT_ALLOWED, SLOW_DOWN } from "./summaries.ts";

const huge = "x".repeat(100_000);

const item = [-83.36, 34.16, -64.98, 48.61];
assert.equal(contains([-64.8, -83.5, 48.9, 34.1], item), false, "a bbox in the wrong axis order does not hold its item");
assert.equal(contains([-180, -90, 180, 90], item), true, "a global bbox holds any item");
assert.equal(contains([170, -20, -170, 0], [175, -10, -175, -5]), true, "a bbox across the antimeridian holds its item");
assert.equal(contains([170, -20, -170, 0], [0, -10, 10, -5]), false, "a bbox across the antimeridian does not hold the other side of the world");
assert.equal(contains([0, -20, 10, 0], [5, -10, 2, -5]), false, "a narrow bbox does not hold an item across the antimeridian");
assert.equal(contains([170, -20, -170, 0], [-175, -10, 175, -5]), false, "a bbox across the antimeridian does not hold an item spanning nearly the globe");
assert.equal(contains([170, -20, -170, 0], [172, -10, 178, -5]), true, "a bbox across the antimeridian holds an item west of the line");
assert.equal(contains([170, -20, -170, 0], [-178, -10, -172, -5]), true, "a bbox across the antimeridian holds an item east of the line");
assert.equal(contains([-180, -90, 180, 90], [175, -10, -175, -5]), true, "a global bbox holds an item across the antimeridian");
assert.equal(contains([-180, 10, 180, 0], [0, 2, 10, 8]), false, "a bbox with south past north is not plausible");
assert.equal(contains([NaN, -90, 180, 90], item), false, "a bbox with a non-number does not hold anything");
assert.equal(contains([-180, -90], item), false, "a short bbox does not hold anything");

assert.equal(singleSlashes("https://bucket.example//data//a.tif"), "https://bucket.example/data/a.tif");
assert.equal(singleSlashes("https://example.com/a/b.tif?x=1//2"), "https://example.com/a/b.tif?x=1//2", "the query is left alone");
assert.equal(singleSlashes("not a url"), "not a url", "an address that does not parse is left alone");
assert.equal(overHttps("s3://bucket/a/b.tif"), "https://bucket.s3.amazonaws.com/a/b.tif");
assert.equal(overHttps("https://example.com/a/b.tif"), "https://example.com/a/b.tif", "web addresses are left alone");
assert.equal(overHttps(`s3://${huge}`), `s3://${huge}`, "a bucket with no key is left alone");

const listed: [string, string] = ["2000-01-01", "2010-01-01"];
assert.equal(nearestDay(listed, "2007-06-01"), "2010-01-01", "a listed collection snaps to the closest date");
assert.equal(nearestDay(listed, "1990-01-01"), "2000-01-01");
assert.equal(nearestDay(listed, "not a day"), "2000-01-01", "an unreadable day falls back to the first listed date");

const span: [string, string] = ["2016-01-01", "2022-12-31"];
const month = (start: string, end: string) => ({ properties: { start_datetime: `${start}T00:00:00+00:00`, end_datetime: `${end}T00:00:00+00:00` } });
assert.equal(periodicDay("2021-01-15", month("2021-01-01", "2021-01-31"), span), "2021-01-15", "a covered day is drawn as asked");
assert.equal(periodicDay("2030-01-15", month("2023-09-01", "2023-09-30"), span), "2023-09-01", "past the last item draws that item's start");
assert.equal(periodicDay("2010-01-01", undefined, span), "2016-01-01", "with no item, before the start draws the first day");
assert.equal(periodicDay("2030-01-15", undefined, span), "2022-12-31", "with no item, past the end draws the last day");
assert.equal(periodicDay("2010-01-15", month("2010-01-01", "2010-01-31"), span), "2010-01-15", "an item before the declared start wins");
assert.equal(periodicDay("2023-09-15", month("2023-09-01", "2023-09-30"), span), "2023-09-15", "an item past the declared end wins");
assert.equal(periodicDay("1990-01-01", month("2023-09-01", "2023-09-30"), span), "2023-09-01", "an item that starts after the asked day draws its start");
assert.equal(dayNote("1990-01-01", "2023-09-01"), "No data for 1990-01-01, so the map shows 2023-09-01.");
assert.equal(periodicDay(undefined, month("2023-09-01", "2023-09-30"), span), "2023-09-01", "no day draws the newest item");
assert.equal(periodicDay(undefined, undefined, span), "2022-12-31", "no day and no item falls back to the end of the range");
assert.equal(periodicDay("2021-01-15", { properties: { datetime: "2021-01-01T00:00:00Z" } }, span), "2021-01-01", "an item with one date covers that day only");
assert.equal(
  periodicDay(undefined, { properties: { start_datetime: huge, end_datetime: 42, datetime: ["2021-01-01"] } }, span),
  "2022-12-31",
  "item dates that are not days are ignored",
);
assert.equal(periodicDay("2021-01-15", "an item", span), "2021-01-15", "an item that is not a record is ignored");

assert.equal(dayNote("2030-01-15", "2023-09-01"), "No data for 2030-01-15, so the map shows 2023-09-01.");
assert.equal(dayNote("2021-01-15", "2021-01-15"), null, "no note when the day is drawn as asked");
assert.equal(dayNote(undefined, "2023-09-01"), null, "no note when no day was asked");

const september = { bbox: [-83.36, 34.16, 0, -64.98, 48.61, 100], ...month("2023-09-01", "2023-09-30") };
const render = { assets: ["cog_default"], rescale: [[0, 1]], colormap_name: "rdbu_r", url: "https://evil.example/x.tif", expression: huge, title: "t" };
const periodic = (id: string) => ({
  id,
  renders: { dashboard: render },
  extent: { spatial: { bbox: [[-64.8, -83.5, 48.9, 34.1]] }, temporal: { interval: [["2016-01-01T00:00:00Z", "2022-12-31T00:00:00Z"]] } },
  links: [{ rel: "items", href: `/c/${id}/items` }],
});
const routes: Record<string, unknown> = {
  "/c/no2": periodic("no2"),
  "/c/empty": periodic("empty"),
  "/c/slow": periodic("slow"),
  "/c/rounded": { ...periodic("rounded"), extent: { ...periodic("rounded").extent, spatial: { bbox: [[-97, 28, -94, 31]] } } },
  "/c/fenced": { ...periodic("fenced"), links: [{ rel: "items", href: "http://10.0.0.1/c/fenced/items" }] },
  "/c/bare": { id: "bare", extent: {} },
  "/c/listed": {
    id: "listed",
    "dashboard:is_periodic": false,
    summaries: { datetime: ["2010-01-01T00:00:00Z", "2000-01-01T00:00:00Z", 42, "junk"] },
    renders: { other: { colormap_name: "<script>", rescale: "0,1" } },
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] } },
  },
};
const asked: string[] = [];
const catalog = http.createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://x");
  asked.push(url.pathname + url.search);
  if (url.pathname === "/c/busy" || url.pathname === "/c/slow/items") return res.writeHead(503, { "retry-after": "0" }).end();
  const items =
    url.pathname === "/c/no2/items"
      ? url.searchParams.get("bbox") === "0,0,1,1" ? [] : [september]
      : url.pathname === "/c/rounded/items"
        ? [{ ...september, bbox: [-97.009, 27.99, -93.99, 31.017] }]
        : [];
  const body = url.pathname.endsWith("/items") ? { features: items } : routes[url.pathname];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
await new Promise<void>((resolve) => catalog.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(catalog.address() as { port: number }).port}`;
const tiler = "https://tiler.example/raster";
const preview = (id: string, datetime?: string, bbox?: number[]) => previewFor(base, `${base}/c/${id}`, id, datetime, bbox, tiler);

try {
  const drawn = await preview("no2", "2030-01-15", [0, 0, 1, 1]);
  assert.ok(drawn.available);
  const tiles = new URL(drawn.tiles.replace(/\{(\w)\}/g, "$1"));
  assert.equal(`${tiles.origin}${tiles.pathname}`, `${tiler}/collections/no2/tiles/WebMercatorQuad/z/x/y`, "tiles come from the chosen tiler");
  assert.deepEqual(
    [...tiles.searchParams],
    [["assets", "cog_default"], ["rescale", "0,1"], ["colormap_name", "rdbu_r"], ["datetime", "2023-09-01T00:00:00Z/2023-09-01T23:59:59Z"]],
    "only known render settings pass, huge values are dropped",
  );
  assert.deepEqual(
    { ...drawn, tiles: undefined },
    {
      available: true,
      tiles: undefined,
      datetime: "2023-09-01",
      dates: [],
      span: ["2016-01-01", "2023-09-01"],
      bounds: [-83.36, 34.16, -64.98, 48.61],
      dashed: true,
      range: [0, 1],
      colormap: "rdbu_r",
      notes: [
        "No data for 2030-01-15, so the map shows 2023-09-01.",
        "The catalog's area for this collection does not hold its items, so the map uses the first item's area, shown dashed.",
        "This collection has no data in the area asked for, so the map is empty there. Another dataset may cover it.",
      ],
    },
    "snaps to the last item, uses its 2D area over a bbox in the wrong axis order, and says the area has no items",
  );
  assert.deepEqual(
    asked.filter((a) => a.startsWith("/c/no2")),
    ["/c/no2", "/c/no2/items?limit=1&datetime=..%2F2030-01-15T23%3A59%3A59Z", "/c/no2/items?limit=1&bbox=0%2C0%2C1%2C1"],
    "one request for the record, one for the day and one for the area",
  );

  const listedDrawn = await preview("listed", "2007-06-01");
  assert.ok(listedDrawn.available);
  assert.equal(listedDrawn.datetime, "2010-01-01", "a listed collection snaps to the closest listed date");
  assert.deepEqual(listedDrawn.dates, ["2000-01-01", "2010-01-01"], "listed dates that are not days are dropped");
  assert.equal(listedDrawn.colormap, null, "a colormap name that is not a plain word is dropped");
  assert.equal(listedDrawn.range, null);
  const newest = await preview("listed");
  assert.equal(newest.available && newest.datetime, "2010-01-01", "no day draws the newest listed date");

  const rounded = await preview("rounded");
  assert.deepEqual(rounded.available && [rounded.dashed, rounded.bounds], [false, [-97, 28, -94, 31]], "an item a hair outside the collection's area is not flagged");

  assert.deepEqual(await preview("empty"), { available: false, reason: "The collection lists no items, so there is nothing to draw." });
  assert.deepEqual(await preview("bare"), {
    available: false,
    reason: "The catalog gives no display settings for this collection, so the tiler cannot colour it.",
  });
  assert.deepEqual(await previewFor(base, `${base}/c/no2`, "other", undefined, undefined, tiler), { available: false, reason: "The catalog did not return this collection." });
  assert.deepEqual(
    await preview("fenced"),
    { available: false, reason: `The collection lists its items at an address ${NOT_ALLOWED}.` },
    "an items link the address guard refuses is not requested",
  );
  assert.deepEqual(await preview("busy"), { available: false, reason: SLOW_DOWN });
  assert.deepEqual(await preview("slow", "2021-01-15"), { available: false, reason: SLOW_DOWN }, "a refused items read is not drawn");
} finally {
  catalog.close();
}

console.log("ok: bbox test, address fixes, day snapping and its note, previews from a local catalog");
