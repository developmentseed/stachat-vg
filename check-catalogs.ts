import assert from "node:assert/strict";
import http from "node:http";
import { readCollections } from "./stac.ts";

const collection = (id: string) => ({ type: "Collection", id, links: [] });

const routes: Record<string, (url: URL) => unknown> = {
  "/api": () => ({ type: "Catalog", links: [{ rel: "data", href: "/api/collections" }] }),
  "/api/collections": (url) =>
    url.searchParams.get("page") === "2"
      ? { collections: [collection("c")], links: [] }
      : {
          collections: [collection("a"), collection("b")],
          links: [{ rel: "next", href: "/api/collections?page=2" }],
        },
  "/static/catalog.json": () => ({
    type: "Catalog",
    links: [
      { rel: "child", href: "x/collection.json" },
      { rel: "child", href: "sub/catalog.json" },
    ],
  }),
  "/static/x/collection.json": () => collection("x"),
  "/static/sub/catalog.json": () => ({ type: "Catalog", links: [{ rel: "child", href: "y/collection.json" }] }),
  "/static/sub/y/collection.json": () => collection("y"),
};

const limits: (string | null)[] = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://local");
  if (url.pathname === "/api/collections") limits.push(url.searchParams.get("limit"));
  const route = routes[url.pathname];
  if (!route) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(route(url)));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const { port } = server.address() as { port: number };
const base = `http://127.0.0.1:${port}`;

const api = await readCollections(`${base}/api`);
assert.deepEqual(api?.records.map((r) => r.record.id), ["a", "b", "c"], "follows next links");
assert.equal(api?.records[0].href, `${base}/api/collections/a`, "href built from the listing when no self link");
assert.equal(limits[0], "100", "asks for a big first page");
assert.equal(api?.truncated, false);

const walked = await readCollections(`${base}/static/catalog.json`);
assert.deepEqual(walked?.records.map((r) => r.record.id).sort(), ["x", "y"], "walks child links into sub-catalogs");
assert.equal(walked?.records.find((r) => r.record.id === "y")?.href, `${base}/static/sub/y/collection.json`);

assert.equal(await readCollections(`${base}/missing`), null, "a 404 root reads as nothing");

console.log(`ok: api ${api?.records.length} collections over 2 pages, static ${walked?.records.length} collections`);
server.close();
