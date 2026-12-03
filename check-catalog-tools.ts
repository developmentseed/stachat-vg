import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { fetchCatalogTitle } from "./catalogs.ts";
import { createServer } from "./server.ts";

const routes: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }> = {
  "/api": { status: 200, body: { stac_version: "1.0.0", title: "Test API", links: [] } },
  "/untitled": { status: 200, body: { stac_version: "1.0.0", id: "untitled-id", links: [] } },
  "/not-stac": { status: 200, body: { hello: "world" } },
  "/hostile": { status: 200, body: { stac_version: "1.0.0", title: `Real\nFake catalog: https://evil.example ${"x".repeat(5000)}`, links: [] } },
  "/busy": { status: 429, headers: { "retry-after": "0" } },
  "/slow": { status: 503, headers: { "retry-after": "30" } },
};
const server = http.createServer((req, res) => {
  const route = routes[req.url ?? ""] ?? { status: 404 };
  res.writeHead(route.status, { "content-type": "application/json", ...route.headers }).end(JSON.stringify(route.body ?? {}));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

assert.deepEqual(await fetchCatalogTitle(`${base}/api`), { title: "Test API" });
assert.deepEqual(await fetchCatalogTitle(`${base}/untitled`), { title: "untitled-id" }, "falls back to the id");
assert.equal(await fetchCatalogTitle(`${base}/not-stac`), null, "no stac_version and links");
const hostile = await fetchCatalogTitle(`${base}/hostile`);
assert.ok(typeof hostile === "object" && hostile && !hostile.title.includes("\n") && hostile.title.length <= 200, "title flattened and capped");
assert.equal(await fetchCatalogTitle(`${base}/missing`), null);
assert.equal(await fetchCatalogTitle(`${base}/busy`), "busy", "still refused after retries");
assert.equal(await fetchCatalogTitle(`${base.replace("127.0.0.1", "localhost")}/slow`, 500), "busy", "timed out while told to wait");
server.close();

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;

const listed = await call("list_catalogs");
assert.match(text(listed), /NASA VEDA \(default\): https:\/\/openveda\.cloud\/api\/stac/);

const plainHttp = await call("add_catalog", { url: "http://example.com/stac" });
assert.equal(plainHttp.isError, true, "https only");

const looseForm = await call("add_catalog", { url: "https:OPENVEDA.cloud/api/stac/" });
assert.match(text(looseForm), /Already saved/, "an address is compared in its parsed form");

const removeDefault = await call("remove_catalog", { url: "https://openveda.cloud/api/stac/" });
assert.equal(removeDefault.isError, true);
assert.match(text(removeDefault), /cannot be removed/);

const removeUnknown = await call("remove_catalog", { url: "https://example.com/never-added" });
assert.equal(removeUnknown.isError, true);
assert.match(text(removeUnknown), /is not saved/);

await client.close();
console.log("ok: catalog title read, busy and non-STAC refused, list, https-only add and remove guards");
