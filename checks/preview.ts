import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const dataDir = mkdtempSync(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const { contains, dayNote, nearestDay, overHttps, periodicDay, previewFor, singleSlashes, TRY_LATER } = await import("../src/preview.ts");
const { NOT_ALLOWED } = await import("../src/summaries.ts");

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

const september = { id: "no2-2023-09", bbox: [-83.36, 34.16, 0, -64.98, 48.61, 100], ...month("2023-09-01", "2023-09-30") };
const render = { assets: ["cog_default"], rescale: [[0, 1]], colormap_name: "rdbu_r", asset_bidx: "cog_default|1", url: "https://evil.example/x.tif", expression: huge, title: "t" };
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
  "/c/ranged": {
    ...periodic("ranged"),
    "dashboard:is_periodic": false,
    summaries: { datetime: ["2021-08-15T00:00:00Z"] },
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] } },
  },
  "/c/unlisted": {
    ...periodic("unlisted"),
    "dashboard:is_periodic": false,
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] } },
  },
};
const fire = { id: "fire", bbox: [-83.36, 34.16, -64.98, 48.61], ...month("2021-08-15", "2021-10-21") };
const web = "https://93.184.215.14";
const tiff = (href: string, profile = "") => ({ href, type: `image/tiff; application=geotiff${profile}` });
const files: Record<string, Record<string, unknown>> = {
  rgb: {
    plain: tiff(`${web}/plain.tif`),
    aot: tiff(`${web}/aot.tif`, "; profile=cloud-optimized"),
    rgb: { ...tiff(`${web}/rgb.tif`, "; profile=cloud-optimized"), title: "True colour", roles: ["visual"] },
  },
  one: { data: tiff(`${web}/one.tif`) },
  shaded: { data: { ...tiff(`${web}/one.tif`), roles: ["visual"] } },
  two: { data: tiff(`${web}/two.tif`) },
  bright: { data: tiff(`${web}/bright.tif`) },
  flat: { data: tiff(`${web}/flat.tif`) },
  height: { data: tiff(`${web}/height.tif`) },
  pressure: { data: tiff(`${web}/pressure.tif`) },
  slashes: { data: tiff(`${web}//a//b.tif`) },
  huge: { data: tiff(`${web}/huge.tif`) },
  odd: { data: tiff(`${web}/odd.tif`) },
  dropped: { data: tiff(`${web}/dropped.tif`) },
  crowded: { data: tiff(`${web}/one.tif`) },
  private: { data: tiff("https://10.0.0.1/x.tif") },
  bucket: { data: tiff("s3://a<b/x.tif") },
  pictures: { thumbnail: { href: `${web}/x.png`, type: "image/png" } },
  polar: { data: tiff(`${web}/one.tif`) },
};
const band = (low: unknown, high: unknown) => ({ percentile_2: low, percentile_98: high, max: 1e9 });
const statistics: Record<string, unknown> = {
  [`${web}/rgb.tif`]: { b1: band(1, 2.3456789), b2: band(3, 4), b3: band(5, 6), b4: band(7, 8) },
  [`${web}/one.tif`]: { b1: band(0.000123456789, 0.000987654321) },
  [`${web}/two.tif`]: { b1: band(0, 1), b2: band(2, 3) },
  [`${web}/bright.tif`]: { b1: band(255, 255), b2: band(0, 255), b3: band(0, 255) },
  [`${web}/flat.tif`]: { b1: band(7, 7) },
  [`${web}/height.tif`]: { b1: band(1521, 1524) },
  [`${web}/pressure.tif`]: { b1: band(101200, 101400), b2: band(0, 255), b3: band(0, 255) },
  [`${web}/a/b.tif`]: { b1: band(0, 1) },
  [`${web}/huge.tif`]: { b1: band(0, 1), padding: huge.repeat(2) },
  [`${web}/odd.tif`]: { b1: band("1", null) },
};
routes["/c/static"] = { id: "static", links: [{ rel: "item", href: "/i/static.json" }] };
routes["/i/static.json"] = { id: "static-item", bbox: [1, 2, 3, 4], properties: { datetime: "2019-01-01T00:00:00Z" }, assets: { data: tiff(`${web}/one.tif`) } };
for (const id of Object.keys(files)) {
  routes[`/c/${id}`] = { id, extent: { temporal: { interval: [["2020-01-01T00:00:00Z", null]] } }, links: [{ rel: "items", href: `/c/${id}/items` }] };
}
const asked: string[] = [];
const registered: { collections: string[]; datetime: string }[] = [];
const catalog = http.createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://x");
  asked.push(url.pathname + url.search);
  if (url.pathname === "/tiler/searches/register" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    return req.on("end", () => {
      const search = JSON.parse(body);
      registered.push(search);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: `s${search.datetime.slice(0, 10).replaceAll("-", "")}` }));
    });
  }
  const busyArea = url.pathname === "/c/crowded/items" && url.searchParams.has("bbox");
  if (url.pathname === "/c/busy" || url.pathname === "/c/slow/items" || busyArea) return res.writeHead(503, { "retry-after": "0" }).end();
  if (url.searchParams.get("url") === `${web}/dropped.tif`) return res.writeHead(200, { "content-type": "application/json" }).write("{", () => res.destroy());
  const fileId = url.pathname.match(/^\/c\/(\w+)\/items$/)?.[1] ?? "";
  const items =
    url.pathname === "/c/no2/items"
      ? url.searchParams.get("bbox") === "0,0,1,1" || url.searchParams.get("datetime")?.startsWith("../2000") ? [] : [september]
      : url.pathname === "/c/rounded/items"
        ? [{ ...september, bbox: [-97.009, 27.99, -93.99, 31.017] }]
        : url.pathname === "/c/ranged/items" || url.pathname === "/c/unlisted/items"
          ? url.searchParams.get("datetime")?.startsWith("../2000") || (url.searchParams.has("bbox") && url.searchParams.has("datetime")) ? [] : [fire]
          : files[fileId]
            ? [{ id: `${fileId}-item`, bbox: fileId === "polar" ? [0, -90, 1, -89] : [1, 2, 3, 4], properties: { datetime: "2020-05-05T10:00:00Z" }, assets: files[fileId] }]
            : [];
  const body =
    url.pathname === "/tiler/cog/statistics"
      ? statistics[url.searchParams.get("url") ?? ""]
      : url.pathname.endsWith("/items") ? { features: items } : routes[url.pathname];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
await new Promise<void>((resolve) => catalog.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(catalog.address() as { port: number }).port}`;
const tiler = `${base}/tiler`;
const preview = (id: string, datetime?: string, bbox?: number[]) => previewFor(base, `${base}/c/${id}`, id, datetime, bbox, { tiler });
const fromFile = (id: string, datetime?: string) => previewFor(base, `${base}/c/${id}`, id, datetime, undefined, { tiler: `${base}/tiler`, fromFile: true });
const statisticsAsked = () => asked.filter((a) => a.startsWith("/tiler/")).map((a) => new URLSearchParams(a.split("?")[1]).get("url"));

try {
  const drawn = await preview("no2", "2030-01-15", [0, 0, 1, 1]);
  assert.ok(drawn.available);
  const tiles = new URL(drawn.tiles.replace(/\{(\w)\}/g, "$1"));
  assert.equal(`${tiles.origin}${tiles.pathname}`, `${tiler}/searches/s20230901/tiles/WebMercatorQuad/z/x/y`, "tiles come from a search registered on the chosen tiler");
  assert.deepEqual(registered.at(-1), { collections: ["no2"], datetime: "2023-09-01T00:00:00Z/2023-09-01T23:59:59Z" }, "the search holds the collection and the drawn day");
  assert.deepEqual(
    [...tiles.searchParams],
    [["assets", "cog_default"], ["rescale", "0,1"], ["colormap_name", "rdbu_r"], ["asset_bidx", "cog_default|1"]],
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
      item: "no2-2023-09",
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
    ["/c/no2", "/c/no2/items?limit=1&datetime=..%2F2030-01-15T23%3A59%3A59Z", "/c/no2/items?limit=1&bbox=0%2C0%2C1%2C1&datetime=..%2F2030-01-15T23%3A59%3A59Z"],
    "one request for the record, one for the day and one for the area on or before that day",
  );
  const early = await preview("no2", "2000-01-15", [5, 5, 6, 6]);
  assert.ok(early.available);
  assert.ok(!early.notes.includes(drawn.notes[2]), "a day before the first item does not limit the area read");

  const listedDrawn = await preview("listed", "2007-06-01");
  assert.ok(listedDrawn.available);
  assert.equal(listedDrawn.datetime, "2010-01-01", "a listed collection snaps to the closest listed date");
  assert.deepEqual(listedDrawn.dates, ["2000-01-01", "2010-01-01"], "listed dates that are not days are dropped");
  assert.equal(listedDrawn.colormap, null, "a colormap name that is not a plain word is dropped");
  assert.equal(listedDrawn.range, null);
  assert.equal(listedDrawn.item, null, "a listed day names no item, two such days draw the same only on the same day");
  const newest = await preview("listed");
  assert.equal(newest.available && newest.datetime, "2010-01-01", "no day draws the newest listed date");

  const inRange = await preview("ranged", "2021-10-01");
  assert.ok(inRange.available);
  assert.equal(registered.at(-1)?.datetime, "2021-10-01T00:00:00Z/2021-10-01T23:59:59Z");
  assert.deepEqual(
    [inRange.datetime, inRange.dates, inRange.notes, inRange.item],
    ["2021-10-01", ["2021-08-15", "2021-10-21"], ["The map shows item fire, which covers 2021-08-15 to 2021-10-21."], "fire"],
    "a day inside an item's range is drawn as asked, says the range and its item, and the picker reaches the range's end",
  );
  const pastRange = await preview("ranged", "2022-06-01");
  assert.deepEqual(
    pastRange.available && [pastRange.datetime, pastRange.notes],
    ["2021-08-15", ["No data for 2022-06-01, so the map shows 2021-08-15."]],
    "a day past every range snaps to the listed date",
  );
  const beforeRange = await preview("ranged", "2000-06-01");
  assert.deepEqual(
    beforeRange.available && [beforeRange.datetime, beforeRange.notes],
    ["2021-08-15", ["No data for 2000-06-01, so the map shows 2021-08-15."]],
    "a day before every range snaps to the listed date",
  );
  const pastRangeArea = await preview("ranged", "2022-06-01", [1, 2, 3, 4]);
  assert.deepEqual(
    pastRangeArea.available && pastRangeArea.notes,
    ["No data for 2022-06-01, so the map shows 2021-08-15."],
    "a day snapped to a listed day searches the area on any day",
  );
  const unlisted = await preview("unlisted", "2021-10-01");
  assert.deepEqual(
    unlisted.available && [unlisted.datetime, unlisted.dates],
    ["2021-10-01", []],
    "with no listed dates the picker is not held to the drawn item's range",
  );

  const rounded = await preview("rounded");
  assert.deepEqual(rounded.available && [rounded.dashed, rounded.bounds], [false, [-97, 28, -94, 31]], "an item a hair outside the collection's area is not flagged");

  assert.deepEqual(await preview("empty"), { available: false, reason: "The collection lists no items, so there is nothing to draw." });
  assert.deepEqual(await preview("bare"), {
    available: false,
    reason: "The catalog gives no display settings for this collection, so the tiler cannot colour it.",
  });
  assert.deepEqual(await previewFor(base, `${base}/c/no2`, "other", undefined, undefined, { tiler }), { available: false, reason: "The catalog did not return this collection." });
  assert.deepEqual(
    await previewFor(base, `${base}/c/no2`, "no2", undefined, undefined, { tiler: `${base}/down` }),
    { available: false, reason: "The shared tiler is busy or did not answer in time. Try again in a few minutes." },
    "a tiler that does not register the search draws nothing",
  );
  assert.deepEqual(
    await preview("fenced"),
    { available: false, reason: `The collection lists its items at an address ${NOT_ALLOWED}.` },
    "an items link the address guard refuses is not requested",
  );
  assert.deepEqual(await preview("busy"), { available: false, reason: TRY_LATER });
  assert.deepEqual(await preview("slow", "2021-01-15"), { available: false, reason: TRY_LATER }, "a refused items read is not drawn");

  const rgb = await fromFile("rgb", "2020-06-01");
  assert.ok(rgb.available);
  assert.ok(rgb.tiles.startsWith(`${base}/tiler/cog/tiles/WebMercatorQuad/{z}/{x}/{y}?`), "file tiles come from the chosen tiler");
  assert.deepEqual(
    [...new URL(rgb.tiles.replace(/\{(\w)\}/g, "$1")).searchParams],
    [["url", `${web}/rgb.tif`], ["bidx", "1"], ["bidx", "2"], ["bidx", "3"]],
    "the cloud-optimized visual file wins and draws its first three bands in their stored colours",
  );
  assert.deepEqual({ ...rgb, tiles: undefined }, {
    available: true,
    tiles: undefined,
    datetime: "2020-05-05",
    dates: [],
    span: null,
    bounds: [1, 2, 3, 4],
    dashed: true,
    range: null,
    colormap: null,
    item: "rgb-item",
    notes: [
      "No data for 2020-06-01, so the map shows 2020-05-05.",
      "Shows one file of this collection (True colour, item rgb-item) through the shared tiler, in the colours stored in it. It is not the whole collection.",
    ],
  });
  const one = await fromFile("one");
  assert.ok(one.available);
  assert.deepEqual([one.range, one.colormap, new URL(one.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("rescale")], [[0.000123457, 0.000987654], "viridis", ["0.000123457,0.000987654"]]);
  const shaded = await fromFile("shaded");
  assert.deepEqual(
    shaded.available && [shaded.colormap, new URL(shaded.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("rescale")],
    ["viridis", ["0.000123457,0.000987654"]],
    "a one-band visual file keeps its colour map stretch",
  );
  const two = await fromFile("two");
  assert.ok(two.available);
  assert.deepEqual(new URL(two.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("bidx"), ["1"], "a two-band file draws its first band");
  const bright = await fromFile("bright");
  assert.ok(bright.available);
  assert.deepEqual(new URL(bright.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("rescale"), [], "an RGB band with no spread draws the stored colours");
  assert.match(bright.notes[0], /in the colours stored in it/);
  assert.deepEqual(
    await fromFile("flat"),
    { available: false, reason: "The collection's file holds one value almost everywhere, so a colour map would show nothing." },
    "a one-band file with no spread is not drawn blank",
  );
  const height = await fromFile("height");
  assert.ok(height.available);
  assert.deepEqual(
    [height.range, new URL(height.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("rescale")],
    [[1521, 1524], ["1521,1524"]],
    "a narrow band of large values keeps both ends apart",
  );
  const pressure = await fromFile("pressure");
  assert.deepEqual(
    pressure.available && new URL(pressure.tiles.replace(/\{(\w)\}/g, "$1")).searchParams.getAll("rescale"),
    ["101200,101400", "0,255", "0,255"],
    "a band of large values does not make an RGB file look flat",
  );
  const slashes = await fromFile("slashes");
  assert.ok(slashes.available);
  assert.match(slashes.notes.at(-1) ?? "", /double slash/, "a repaired address says so");
  assert.deepEqual(statisticsAsked().slice(-2), [`${web}//a//b.tif`, `${web}/a/b.tif`], "the given address is tried first");
  const unreadable = "The shared tiler could not read this collection's file. It may not be public, or not a cloud-optimized GeoTIFF.";
  assert.deepEqual(await fromFile("huge"), { available: false, reason: unreadable }, "an oversized statistics reply is not read");
  assert.deepEqual(await fromFile("odd"), { available: false, reason: unreadable }, "statistics that are not numbers are refused");
  assert.deepEqual(
    await previewFor(base, `${base}/c/crowded`, "crowded", undefined, [0, 0, 1, 1], { tiler: `${base}/tiler`, fromFile: true }),
    { available: false, reason: TRY_LATER },
    "a refused area read does not draw a file from elsewhere",
  );
  assert.deepEqual(await fromFile("dropped"), { available: false, reason: unreadable }, "a tiler that drops the reply halfway is not drawn");
  const notPublic = { available: false, reason: `The collection's file is at an address ${NOT_ALLOWED}, so the shared tiler is not given it.` };
  const before = statisticsAsked().length;
  assert.deepEqual(await fromFile("private"), notPublic);
  assert.deepEqual(
    await fromFile("bucket"),
    { available: false, reason: "The collection's item gives no readable address for its file." },
    "an address that does not parse is not passed on",
  );
  assert.equal(statisticsAsked().length, before, "the tiler is never given those addresses");
  const fromStatic = await fromFile("static");
  assert.equal(fromStatic.available && fromStatic.datetime, "2019-01-01", "a static catalog's first item link is read");
  const staticArea = await previewFor(base, `${base}/c/static`, "static", undefined, [0, 0, 1, 1], { tiler: `${base}/tiler`, fromFile: true });
  assert.match(String(staticArea.available && staticArea.notes.at(-1)), /cannot be searched by area/, "an area in a static catalog is said to be ignored");
  assert.deepEqual(
    await fromFile("polar"),
    { available: false, reason: "The file found lies near a pole, outside what the map shows. Give an area to draw a file there." },
    "a file past the map's latitudes is not drawn",
  );
  assert.deepEqual(await fromFile("pictures"), { available: false, reason: "The collection's item has no GeoTIFF file, so the tiler has nothing to draw." });

  const area = () => preview("no2", "2021-01-15", [1, 2, 3, 4]);
  const start = asked.length;
  const [first, together] = await Promise.all([area(), area()]);
  assert.equal(asked.length - start, 4, "calls that arrive together share one read of the record, the day and the area, and one search");
  assert.deepEqual(together, first);
  assert.deepEqual(await area(), first);
  assert.deepEqual([await fromFile("one"), await preview("busy")], [one, { available: false, reason: TRY_LATER }]);
  assert.equal(asked.length - start, 4, "repeated previews ask neither the catalog nor the tiler, and a busy answer is held too");
  await preview("no2", "2021-01-16", [1, 2, 3, 4]);
  await preview("no2", "2021-01-15", [1, 2, 3, 5]);
  assert.equal(asked.length - start, 12, "another day or area is read");

  const realNow = Date.now;
  routes["/c/no2"] = { ...periodic("no2"), renders: { dashboard: { ...render, colormap_name: "viridis" } } };
  try {
    Date.now = () => realNow() + 6 * 60_000;
    assert.deepEqual(await preview("busy"), { available: false, reason: TRY_LATER });
    assert.ok(asked.length - start > 12, "a busy answer is asked again after a while");
    const kept = await area();
    assert.equal(kept.available && kept.colormap, "rdbu_r", "a preview is kept longer");
    Date.now = () => realNow() + 61 * 60_000;
    const changed = await area();
    assert.equal(changed.available && changed.colormap, "viridis", "a change in the catalog shows within the hour");
  } finally {
    Date.now = realNow;
  }
} finally {
  catalog.close();
}

console.log("ok: bbox test, address fixes, day snapping and its note, previews from a local catalog, kept previews");
