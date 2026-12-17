import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const dataDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const { updateCatalogs } = await import("../src/catalogs.ts");
const { lineOf, overviewOf, rank, SLOW_DOWN, summaryOf, toDetail } = await import("../src/summaries.ts");
const { createServer } = await import("../src/server.ts");
const detail = toDetail({}, "");

assert.equal(
  lineOf({ id: "fires", title: "Fires", bbox: [-180, -90, 180, 90], start: "2020-01-01", end: null, text: "", href: "", detail }),
  "fires: Fires. 2020-01-01 to now. Global.",
);
assert.equal(
  lineOf({ id: "lake", title: "Lake", bbox: [-1.234, 2, 3, 4], start: null, end: null, text: "", href: "", detail }),
  "lake: Lake. No dates. Area [-1.2, 2, 3, 4].",
);

const many = Array.from({ length: 500 }, (_, i) => ({
  id: `c${i}`,
  title: Array.from({ length: 20 }, (_, j) => `${"w".repeat(25)}${i}x${j}`).join(" "),
  bbox: null,
  start: null,
  end: null,
  text: "",
  href: "",
  detail,
}));
assert.ok(overviewOf(many).length < 1500, "the overview of a large catalog stays short");
assert.equal(
  overviewOf([
    { ...many[0], title: "Fire fire data of 2020 Énergie", start: "2001-05-01", end: "2010-01-01", bbox: [-180, -90, 180, 90] },
    { ...many[1], title: "NO2 and fire", start: "1999-01-01", end: "2005-01-01", bbox: [1, 2, 3, 4] },
    { ...many[2], title: "NO2" },
  ]),
  "Dated 1999-01-01 to 2010-01-01. 1 global, 1 regional, 1 with no area. Most frequent words in titles: fire (2), no2 (2), énergie (1).",
  "words counted once per title, accents kept, filler, short words and years left out",
);

const named = (id: string, title: string, text = "") => ({ ...many[0], id, title, text });
const order = (query: string, ...collections: ReturnType<typeof named>[]) => rank(collections, query.split(" ")).map((c) => c.id);
assert.deepEqual(order("fire", named("a", "Smoke", "fire smoke"), named("b", "Fire")), ["b", "a"], "a word in the title ranks above one only in the description");
assert.deepEqual(order("snow", named("a", "Snowfall"), named("b", "Snow depth")), ["b", "a"], "a whole word in the title ranks above part of a word");
assert.deepEqual(order("night lights", named("a", "Night lamps", "lights"), named("b", "Nightlights")), ["b", "a"], "query words written together in the title count as both");
assert.deepEqual(order("night lights", named("burma-night-lights", "Night lights"), named("nightlights-hd", "Nightlights")), ["nightlights-hd", "burma-night-lights"], "an id that starts with the query ranks first among ties");
assert.deepEqual(order("rain fire", named("a", "Fire"), named("b", "Smoke", "rain and fire")), ["b", "a"], "matching more query words still comes first");

const collection = (id: string, description: string, bbox = [-180, -90, 180, 90]) => ({
  type: "Collection",
  id,
  title: id.toUpperCase(),
  description,
  keywords: ["satellite"],
  extent: { spatial: { bbox: [bbox] }, temporal: { interval: [["2020-01-01T00:00:00Z", null]] } },
  links: [],
});
const routes: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }> = {
  "/catalog.json": {
    status: 200,
    body: {
      type: "Catalog",
      links: [
        { rel: "child", href: "burn/collection.json" },
        { rel: "child", href: "rain/collection.json" },
        { rel: "child", href: "dem/collection.json" },
      ],
    },
  },
  "/dem/collection.json": { status: 200, body: collection("dem", "Elevation model", [10, 20, -100, 11, 21, 3000]) },
  "/burn/collection.json": { status: 200, body: collection("burn", "Active [fire](https://example.com) detections") },
  "/rain/collection.json": { status: 200, body: collection("rain", "Daily precipitation") },
  "/refusing.json": { status: 429, headers: { "retry-after": "0" } },
  "/empty.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "gone/collection.json" }] } },
  "/slow.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "rain/collection.json" }, { rel: "child", href: "hanging" }] } },
  "/mixed.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "rain/collection.json" }, { rel: "child", href: "http://localhost/burn/collection.json" }] } },
  "/fenced.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "s3://bucket/burn/collection.json" }, { rel: "child", href: "gone/collection.json" }] } },
  "/burst.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "rain/collection.json" }] } },
  "/partly.json": { status: 200, body: { type: "Catalog", links: [{ rel: "child", href: "rain/collection.json" }, { rel: "child", href: "refusing.json" }] } },
  "/flaky.json": { status: 429, headers: { "retry-after": "0" } },
};
let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  if (req.url === "/hanging") return;
  const route = routes[req.url ?? ""] ?? { status: 404 };
  res.writeHead(route.status, { "content-type": "application/json", ...route.headers }).end(JSON.stringify(route.body ?? {}));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

await updateCatalogs(() => [
  { url: `${base}/catalog.json`, title: "Local test" },
  { url: `${base}/refusing.json`, title: "Refusing" },
  { url: `${base}/empty.json`, title: "Empty" },
  { url: `${base}/slow.json`, title: "Slow" },
  { url: `${base}/mixed.json`, title: "Mixed" },
  { url: `${base}/fenced.json`, title: "Fenced" },
]);

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
const search = async (query: string, catalog: string) =>
  (await client.callTool({ name: "search_collections", arguments: { query, catalog } })) as CallToolResult;
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;

await fs.writeFile(path.join(dataDir, ".summary-index.json"), "{ half written");

try {
  const first = await search("fire", "local");
  assert.match(text(first), /burn: BURN\. 2020-01-01 to now\. Global\./, "a broken cache file reads as empty, description words match, markdown links removed");
  assert.doesNotMatch(text(first), /rain:/);
  const sent = requests;
  const cache = JSON.parse(await fs.readFile(path.join(dataDir, ".summary-index.json"), "utf-8"));
  for (const entry of Object.values(cache)) delete (entry as { timedOut?: boolean }).timedOut;
  await fs.writeFile(path.join(dataDir, ".summary-index.json"), JSON.stringify(cache));

  const second = await search("precipitation", "Local test");
  assert.match(text(second), /rain: RAIN/);
  assert.match(text(second), /Read under an hour ago/);
  assert.equal(requests, sent, "a second search reads the cache, not the catalog");
  assert.doesNotMatch(text(second), /did not answer in time/, "a cached entry without the timeout flag reads as complete");
  assert.match(text(await search("satellite precipitation", "local")), /^In Local test:.*\nrain: RAIN.*\n(burn|dem): /, "the collection matching both words comes first");

  const local = `${base}/catalog.json`;
  await fs.writeFile(path.join(dataDir, ".summary-index.json"), JSON.stringify({ ...cache, [local]: { ...cache[local], truncated: true, at: Date.now() - 2.5 * 3_600_000 } }));
  assert.match(text(await search("rain", "local")), /^In Local test: Only the first 3 were read\. Read 2 h ago\.\n/, "a capped list and the cache age are noted");
  await fs.writeFile(path.join(dataDir, ".summary-index.json"), JSON.stringify(cache));

  const slow = await summaryOf({ url: `${base}/slow.json`, title: "Slow" }, 500);
  assert.equal(typeof slow === "object" && slow.notes, " Some links did not answer in time, so the list may be incomplete.");
  const beforeSlow = requests;
  const slowCached = await search("rain", "Slow");
  assert.equal(requests, beforeSlow, "a list with timed-out links is still cached");
  assert.match(text(slowCached), /^In Slow: Some links did not answer in time, so the list may be incomplete\. Read under an hour ago\.\nrain: RAIN/, "the cached reply carries the note");

  const overview = (await client.callTool({ name: "search_collections", arguments: { catalog: "local" } })) as CallToolResult;
  assert.match(
    text(overview),
    /^Local test has 3 collections\. Read under an hour ago\. Dated 2020-01-01 to now\. 2 global, 1 regional\. Most frequent words in titles: (burn|rain|dem) \(1\), (burn|rain|dem) \(1\), (burn|rain|dem) \(1\)\.\nSearch with a keyword/,
    "no query gives an overview of the catalog",
  );

  assert.match(text(await search("rain", "Mixed")), /^In Mixed: Some links point at addresses this server does not request \(not https, or on a private network\), so the list may be incomplete\.\nrain: RAIN/);
  assert.match(text(await search("rain", "Mixed")), /may be incomplete\. Read under an hour ago\./, "the cached reply carries the note");
  const fenced = await search("rain", "Fenced");
  assert.equal(fenced.isError, true);
  assert.equal(
    text(fenced),
    "None of the collections of Fenced could be read. Some of its links point at addresses this server does not request (not https, or on a private network).",
    "a catalog with an s3 link and a missing one says what is known, not that it has no datasets",
  );

  const elevation = await search("elevation", "local");
  assert.match(text(elevation), /dem: DEM\. 2020-01-01 to now\. Area \[10, 20, 11, 21\]\./, "a 3D bbox drops its heights");

  const none = await search("snow", "local");
  assert.match(text(none), /No datasets in Local test match "snow"/);

  const refused = await search("fire", "Refusing");
  assert.equal(refused.isError, true);
  assert.equal(text(refused), SLOW_DOWN);

  const beforeBurst = requests;
  const burst = await Promise.all(Array.from({ length: 5 }, () => summaryOf({ url: `${base}/burst.json`, title: "Burst" })));
  assert.equal(requests - beforeBurst, 2, "calls that arrive together share one read");
  for (const reply of burst) assert.deepEqual(reply, burst[0]);

  const flaky = { url: `${base}/flaky.json`, title: "Flaky" };
  assert.equal(await summaryOf(flaky, undefined, 300), SLOW_DOWN);
  const afterRefusal = requests;
  assert.equal(await summaryOf(flaky, undefined, 300), SLOW_DOWN, "a refused catalog counts as busy");
  assert.equal(requests, afterRefusal, "without another request");
  routes["/flaky.json"] = routes["/burst.json"];
  await sleep(350);
  const recovered = await summaryOf(flaky, undefined, 300);
  assert.equal(typeof recovered === "object" && recovered.collections[0].id, "rain", "after the busy period it is read again");

  const partly = { url: `${base}/partly.json`, title: "Partly" };
  const partial = await summaryOf(partly, undefined, 300);
  assert.equal(typeof partial === "object" && partial.refused, true);
  assert.match(typeof partial === "object" ? partial.notes : "", /refused some requests, so the list may be incomplete/);
  const afterPartial = requests;
  assert.deepEqual(await summaryOf(partly, undefined, 300), partial, "a partial read is served again in the busy period");
  assert.equal(requests, afterPartial, "without another request");

  await search("fire", "Empty");
  const beforeEmpty = requests;
  await search("fire", "Empty");
  assert.ok(requests > beforeEmpty, "an empty read is not cached");

  const cacheFile = path.join(dataDir, ".summary-index.json");
  await fs.rm(cacheFile);
  await fs.mkdir(cacheFile);
  const unwritable = await search("rain", "local");
  assert.match(text(unwritable), /rain: RAIN/, "a cache that cannot be written still answers");
  await fs.rmdir(cacheFile);

  await fs.writeFile(cacheFile, "null");
  assert.match(text(await search("rain", "local")), /rain: RAIN/, "a cache file that is not an object reads as empty");

  const unknown = await search("fire", "nowhere");
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /is not a saved catalog/);
} finally {
  await client.close();
  server.close();
}

console.log("ok: lineOf, catalog overview, ranking by title and id, broken cache file recovered, keyword search over a local catalog, best match first, cache reused, capped list and cache age noted, timed-out links noted, slow-down and unknown catalog refused, reads shared, failed and partial reads held for a while");
