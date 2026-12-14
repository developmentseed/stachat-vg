import assert from "node:assert/strict";
import http from "node:http";
import { getJson, mayRequest, readCollections } from "../src/stac.ts";

const collection = (id: string) => ({ type: "Collection", id, links: [] });
const json = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });

const refuse = () => ({ status: 429, body: "", headers: { "retry-after": "0" } });

const routes: Record<string, (url: URL) => { status: number; body: string; headers?: Record<string, string> } | null> = {
  "/hanging": () => null,
  "/refusing": refuse,
  "/partly/catalog.json": () =>
    json({
      type: "Catalog",
      links: [
        { rel: "child", href: "ok/collection.json" },
        { rel: "child", href: "busy/collection.json" },
      ],
    }),
  "/partly/ok/collection.json": () => json(collection("ok")),
  "/partly/busy/collection.json": refuse,
  "/slow/catalog.json": () => json({ type: "Catalog", links: [{ rel: "child", href: "/partly/ok/collection.json" }, { rel: "child", href: "/hanging" }] }),
  "/stuck/catalog.json": () => json({ type: "Catalog", links: [{ rel: "child", href: "/hanging" }] }),
  "/sluggish": () => json({ type: "Catalog", links: [{ rel: "data", href: "/sluggish/collections" }] }),
  "/sluggish/collections": (url) => (url.searchParams.has("limit") ? null : json({ collections: [collection("s")], links: [] })),
  "/api": () => json({ type: "Catalog", links: [{ rel: "data", href: "/api/collections" }] }),
  "/api/collections": (url) =>
    json(
      url.searchParams.get("page") === "2"
        ? { collections: [collection("c")], links: [] }
        : { collections: [collection("a"), collection("b")], links: [{ rel: "next", href: "/api/collections?page=2" }] },
    ),
  "/strict": () => json({ type: "Catalog", links: [{ rel: "data", href: "/strict/collections" }] }),
  "/strict/collections": (url) =>
    url.searchParams.has("limit") ? { status: 400, body: "" } : json({ collections: [collection("s")], links: [] }),
  "/busy": () => json({ type: "Catalog", links: [{ rel: "data", href: "/busy/collections" }] }),
  "/busy/collections": (url) => (url.searchParams.has("limit") ? refuse() : json({ collections: [collection("b")], links: [] })),
  "/odd": () => json({ type: "Catalog", links: [{ rel: "data", href: "/odd/collections" }] }),
  "/odd/collections": () => json({ collections: {}, links: [{ rel: "next", href: "http://[bad" }] }),
  "/endless": () => json({ type: "Catalog", links: [{ rel: "data", href: "/endless/collections" }] }),
  "/endless/collections": (url) => {
    const page = Number(url.searchParams.get("page") ?? 0);
    return json({
      collections: Array.from({ length: 100 }, (_, i) => collection(`e${page}-${i}`)),
      links: [{ rel: "next", href: `/endless/collections?page=${page + 1}` }],
    });
  },
  "/static/catalog.json": () =>
    json({
      type: "Catalog",
      links: [
        { rel: "child", href: "x/collection.json" },
        { rel: "child", href: "sub/catalog.json" },
        { rel: "child", href: "broken.json" },
        { rel: "child", href: "http://[bad" },
        null,
      ],
    }),
  "/static/x/collection.json": () => json(collection("x")),
  "/static/sub/catalog.json": () =>
    json({
      type: "Catalog",
      links: [
        { rel: "child", href: "y/collection.json" },
        { rel: "child", href: "../x/collection.json" },
      ],
    }),
  "/static/sub/y/collection.json": () => json(collection("y")),
  "/static/broken.json": () => ({ status: 200, body: "<html>not json</html>" }),
  "/guarded/catalog.json": () =>
    json({
      type: "Catalog",
      links: [
        { rel: "child", href: "ok.json" },
        { rel: "child", href: `http://localhost:${port}/leak.json` },
        { rel: "child", href: "https://10.0.0.1/collection.json" },
        { rel: "child", href: "/redirect?to=/guarded/moved.json" },
        { rel: "child", href: `/redirect?to=http://localhost:${port}/leak.json` },
        { rel: "child", href: "/redirect?to=https://192.168.0.1/collection.json" },
        { rel: "child", href: "/redirect?to=/redirect" },
      ],
    }),
  "/guarded/ok.json": () => json(collection("ok")),
  "/guarded/moved.json": () => json(collection("moved")),
  "/redirect": (url) => ({ status: 302, body: "", headers: { location: url.searchParams.get("to") ?? "/redirect" } }),
  "/fenced": () => json({ type: "Catalog", links: [{ rel: "data", href: `http://localhost:${port}/leak.json` }] }),
  "/leaky": () => json({ type: "Catalog", links: [{ rel: "data", href: "/leaky/collections" }] }),
  "/leaky/collections": () => json({ collections: [collection("l")], links: [{ rel: "next", href: `http://localhost:${port}/leak.json` }] }),
};

const requested: URL[] = [];
const requestsTo = (pathname: string) => requested.filter((url) => url.pathname === pathname);
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://local");
  requested.push(url);
  const route = routes[url.pathname];
  if (!route) return void res.writeHead(404).end();
  const answer = route(url);
  if (!answer) return;
  const { status, body, headers } = answer;
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(body);
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const { port } = server.address() as { port: number };
const base = `http://127.0.0.1:${port}`;

const api = await readCollections(`${base}/api`);
assert.deepEqual(api?.records.map((r) => r.record.id), ["a", "b", "c"], "follows next links");
assert.equal(api?.records[0].href, `${base}/api/collections/a`, "href built from the listing when no self link");
assert.equal(requestsTo("/api/collections")[0].searchParams.get("limit"), "100", "asks for a big first page");
assert.equal(api?.truncated, false);

const strict = await readCollections(`${base}/strict`);
assert.deepEqual(strict?.records.map((r) => r.record.id), ["s"], "falls back to the default page when limit is rejected");

const busy = await readCollections(`${base}/busy`);
assert.deepEqual(busy, { records: [], truncated: true, refused: true, timedOut: false, skipped: false }, "a refused big page is reported as refused");
assert.equal(requestsTo("/busy/collections").filter((url) => !url.searchParams.has("limit")).length, 0, "no fallback page from a refusing server");

const odd = await readCollections(`${base}/odd`);
assert.deepEqual(odd?.records, [], "a listing that is not an array and a malformed next link read as no collections");

const endless = await readCollections(`${base}/endless`);
assert.equal(endless?.records.length, 500, "stops at the collection cap");
assert.equal(endless?.truncated, true);
assert.equal(requestsTo("/endless/collections").length, 5, "no page fetched past the cap");

const walked = await readCollections(`${base}/static/catalog.json`);
assert.deepEqual(walked?.records.map((r) => r.record.id).sort(), ["x", "y"], "walks sub-catalogs, skips broken and malformed children, lists a repeat link once");
assert.equal(walked?.records.find((r) => r.record.id === "y")?.href, `${base}/static/sub/y/collection.json`);
assert.equal(walked?.truncated, false);

assert.equal(await readCollections(`${base}/missing`), null, "a 404 root reads as nothing");
assert.equal(api?.refused, false);

assert.deepEqual(await readCollections(`${base}/refusing`), { records: [], truncated: true, refused: true }, "a refusing root is told apart from a missing one");
const partly = await readCollections(`${base}/partly/catalog.json`);
assert.deepEqual(partly?.records.map((r) => r.record.id), ["ok"]);
assert.equal(partly?.refused, true, "a refused child is reported");

const slow = await readCollections(`${base}/slow/catalog.json`, 500);
assert.deepEqual(slow?.records.map((r) => r.record.id), ["ok"]);
assert.deepEqual([slow?.refused, slow?.timedOut], [false, true], "a timed-out child is reported apart from a refusal");
assert.equal((await readCollections(`${base}/stuck/catalog.json`, 500))?.refused, true, "a walk where every child times out reads as busy");
assert.equal((await readCollections(`${base}/sluggish`, 500))?.refused, true, "a timed-out big page reads as busy");
assert.equal(requestsTo("/sluggish/collections").length, 1, "no fallback page after a timed-out big page");

const timedOut = { refused: false, timedOut: false, skipped: false };
assert.equal(await getJson(`${base}/hanging`, base, timedOut, 200), null);
assert.deepEqual(timedOut, { refused: false, timedOut: true, skipped: false }, "a timeout is told apart from a refusal");

const allowed = ["https://8.8.8.8/x", "https://[2001:4860::8888]/", `${base}/any`];
const refusedAddresses = [
  "http://8.8.8.8/",
  "https://user:pw@8.8.8.8/",
  "file:///etc/passwd",
  "s3://bucket/collection.json",
  "javascript:alert(1)",
  `http://localhost:${port}/`,
  `https://127.0.0.1:${port}/`,
  "https://LocalHost/",
  "https://0x7f000001/",
  "https://2130706433/",
  "https://127.0.0.1./",
  "https://0/",
  "https://10.1.2.3/",
  "https://100.64.0.1/",
  "https://172.31.0.1/",
  "https://192.168.1.1/",
  "https://169.254.169.254/latest/meta-data/",
  "https://[::1]/",
  "https://[::]/",
  "https://[::ffff:127.0.0.1]/",
  "https://[::ffff:10.0.0.1]/",
  "https://[fd00::1]/",
  "https://[fe80::1]/",
];
for (const address of allowed) assert.equal(await mayRequest(base, address), true, address);
for (const address of refusedAddresses) assert.equal(await mayRequest(base, address), false, address);

const guarded = await readCollections(`${base}/guarded/catalog.json`);
assert.deepEqual(guarded?.records.map((r) => r.record.id).sort(), ["moved", "ok"], "same-origin links and redirects are followed");
assert.equal(guarded?.skipped, true, "links to plain http, a private address or a redirect to either are skipped and reported");
assert.equal(requestsTo("/leak.json").length, 0, "a skipped address is never requested");
assert.equal(requestsTo("/redirect").filter((url) => !url.search).length, 5, "a redirect loop stops after a few hops");
const fenced = await readCollections(`${base}/fenced`);
assert.deepEqual([fenced?.records, fenced?.refused, fenced?.skipped], [[], false, true], "a catalog whose every link is skipped reads as skipped, not busy");
const leaky = await readCollections(`${base}/leaky`);
assert.deepEqual([leaky?.records.map((r) => r.record.id), leaky?.skipped, leaky?.truncated], [["l"], true, true], "a skipped next link ends the listing");

console.log(`ok: api ${api?.records.length} over 2 pages, strict fallback, endless capped at ${endless?.records.length}, static ${walked?.records.length}, refusals and timeouts reported, ${refusedAddresses.length} addresses refused, skipped links reported`);
server.closeAllConnections();
server.close();
