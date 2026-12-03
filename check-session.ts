import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const dataDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
process.env.STACHAT_DATA_DIR = dataDir;
const { updateCatalogs } = await import("./catalogs.ts");
const { createServer } = await import("./server.ts");
const { SLOW_DOWN } = await import("./summaries.ts");

const collection = (id: string) => ({ type: "Collection", id, title: id.toUpperCase(), description: `${id} data`, links: [] });
const routes: Record<string, unknown> = {
  "/catalog.json": { type: "Catalog", links: [{ rel: "child", href: "burn/collection.json" }] },
  "/burn/collection.json": collection("burn"),
};
const busy = new Set<string>();
const server = http.createServer((req, res) => {
  if (busy.has(req.url ?? "")) return res.writeHead(503, { "retry-after": "0" }).end();
  const body = routes[req.url ?? ""];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const local = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/catalog.json`, title: "Local test" };
await updateCatalogs(() => [local]);

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;
const open = async () => {
  const opened = await call("open_view", { catalog: "local" });
  return { opened, session: (opened.structuredContent as { session: string }).session };
};
const sessionFile = (session: string) => path.join(dataDir, `.session-${session}.json`);

try {
  for (const session of ["", "../.catalogs", crypto.randomUUID()]) {
    const refused = await call("get_selection", { session });
    assert.equal(refused.isError, true, `refuses session "${session}"`);
    assert.match(text(refused), /Call open_view again/);
  }

  const { opened, session } = await open();
  assert.match(text(opened), new RegExp(`^Session ${session}\\. .* 1 collections of Local test`));
  assert.deepEqual(
    opened.structuredContent,
    { session, catalog: local, collections: [{ id: "burn", title: "BURN", bbox: null, start: null, end: null }] },
    "lists the catalog's collections with nothing picked",
  );

  assert.match(text(await call("get_selection", { session })), /Nothing selected yet/);
  await call("report_selection", { session, text: "picked burn" });
  assert.equal(text(await call("get_selection", { session })), "picked burn");
  assert.equal((await call("report_selection", { session, text: "x".repeat(1001) })).isError, true, "a selection is capped");
  const quick = await Promise.all(["a", "b", "c"].map((pick) => call("report_selection", { session, text: pick })));
  assert.ok(quick.every((r) => !r.isError), "quick picks in one process all save");

  assert.match(text(await call("search_collections", { query: "burn", session })), /^In Local test:/, "searches the session's catalog");
  assert.match(text(await call("search_collections", { query: "burn", session: crypto.randomUUID() })), /Call open_view again/);

  const card = await call("describe_collection", { session, id: "burn" });
  assert.equal(card.isError, undefined);
  assert.equal((card.structuredContent as { description: string }).description, "burn data", "describes a collection of the session's catalog");
  assert.match(text(await call("describe_collection", { session, id: "../catalog.json" })), /has no collection/, "an unknown id is refused");
  assert.match(text(await call("describe_collection", { session: crypto.randomUUID(), id: "burn" })), /Call open_view again/);
  routes["/burn/collection.json"] = collection("rain");
  assert.match(text(await call("describe_collection", { session, id: "burn" })), /did not return/, "a record with another id is refused");
  busy.add("/burn/collection.json");
  assert.equal(text(await call("describe_collection", { session, id: "burn" })), SLOW_DOWN, "a refused fetch says the catalog is busy");
  busy.clear();
  routes["/burn/collection.json"] = collection("burn");
  const cacheFile = path.join(dataDir, ".summary-index.json");
  const old = { [local.url]: { at: Date.now(), truncated: false, collections: [{ id: "burn", title: "BURN", bbox: null, start: null, end: null, text: "" }] } };
  await fs.writeFile(cacheFile, JSON.stringify(old));
  assert.equal((await call("describe_collection", { session, id: "burn" })).isError, undefined, "a cache entry without addresses is read again");
  assert.match(await fs.readFile(cacheFile, "utf-8"), /"href":"http/, "and rewritten with them");
  await fs.rm(cacheFile);
  routes["/catalog.json"] = { type: "Catalog", links: [{ rel: "child", href: "burn/collection.json" }, { rel: "child", href: "rain/collection.json" }] };
  busy.add("/rain/collection.json");
  assert.equal(text(await call("describe_collection", { session, id: "rain" })), SLOW_DOWN, "a collection missing from a partly refused read says busy");
  busy.clear();

  const other = await open();
  assert.notEqual(other.session, session);
  assert.match(text(await call("get_selection", { session: other.session })), /Nothing selected yet/, "sessions kept apart");

  const dayAgo = new Date(Date.now() - 25 * 3_600_000);
  await fs.utimes(sessionFile(session), dayAgo, dayAgo);
  assert.match(text(await call("get_selection", { session })), /Call open_view again/, "an idle session expires");
  await open();
  await assert.rejects(fs.stat(sessionFile(session)), "the next open_view removes expired sessions");
  await assert.rejects(fs.stat(path.join(dataDir, `.selection-${session}.txt`)), "and their selection");
} finally {
  await client.close();
  server.close();
  await fs.rm(dataDir, { recursive: true });
}

console.log("ok: open_view starts a session on a catalog, selection stored and read, session's catalog searched, collection card described, unknown and expired sessions refused and removed");
