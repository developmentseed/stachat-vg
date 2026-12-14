import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const dataDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const catalogsFile = path.join(dataDir, ".catalogs.json");
const { DEFAULT_CATALOG, fetchCatalogTitle, normalizeUrl } = await import("../src/catalogs.ts");
const { createServer } = await import("../src/server.ts");

const routes: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }> = {
  "/api": { status: 200, body: { stac_version: "1.0.0", title: "Test API", links: [] } },
  "/untitled": { status: 200, body: { stac_version: "1.0.0", id: "untitled-id", links: [] } },
  "/not-stac": { status: 200, body: { hello: "world" } },
  "/hostile": { status: 200, body: { stac_version: "1.0.0", title: `Real\nFake catalog: https://evil.example ${"x".repeat(5000)}`, links: [] } },
  "/busy": { status: 429, headers: { "retry-after": "0" } },
  "/slow": { status: 503, headers: { "retry-after": "30" } },
  "/moved": { status: 302, headers: { location: "/api" } },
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
assert.equal(await fetchCatalogTitle(`${base}/moved`), "redirected", "a redirect is not followed");
server.close();
server.closeAllConnections();
assert.equal(await fetchCatalogTitle(`${base}/api`), "unreachable", "a failed connection is not read as non-STAC");

assert.equal(normalizeUrl(" https://OpenVEDA.cloud/api/stac/ "), DEFAULT_CATALOG.url, "host case and trailing slash ignored");

globalThis.fetch = async () => Response.json({ stac_version: "1.0.0", title: "Example API", links: [] });

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;

try {
  const listed = await call("list_catalogs");
  assert.match(text(listed), /NASA VEDA \(default\): https:\/\/openveda\.cloud\/api\/stac/);

  const plainHttp = await call("add_catalog", { url: "http://example.com/stac" });
  assert.equal(plainHttp.isError, true, "https only");

  const looseForm = await call("add_catalog", { url: "https:OPENVEDA.cloud/api/stac/" });
  assert.match(text(looseForm), /Already saved/, "an address is compared in its parsed form");

  const added = await call("add_catalog", { url: "https://STAC.example/api/" });
  assert.equal(added.isError, undefined);
  assert.match(text(added), /Saved "Example API"/);
  assert.match(text(added), /Example API: https:\/\/stac\.example\/api$/m);
  assert.deepEqual(JSON.parse(await fs.readFile(catalogsFile, "utf-8")), [{ url: "https://stac.example/api", title: "Example API" }]);

  const again = await call("add_catalog", { url: "https://stac.example/api" });
  assert.match(text(again), /Already saved/);

  const removeDefault = await call("remove_catalog", { url: "https://openveda.cloud/api/stac/" });
  assert.equal(removeDefault.isError, true);
  assert.match(text(removeDefault), /cannot be removed/);

  const removeUnknown = await call("remove_catalog", { url: "https://example.com/never-added" });
  assert.equal(removeUnknown.isError, true);
  assert.match(text(removeUnknown), /is not saved/);

  const removed = await call("remove_catalog", { url: "https://Stac.Example/api/" });
  assert.equal(removed.isError, undefined);
  assert.match(text(removed), /Removed/);
  assert.doesNotMatch(text(removed), /stac\.example/);
  assert.deepEqual(JSON.parse(await fs.readFile(catalogsFile, "utf-8")), []);

  await fs.writeFile(catalogsFile, "{ half written");
  for (const [name, args] of [["list_catalogs", {}], ["add_catalog", { url: "https://stac.example/other" }], ["remove_catalog", { url: "https://stac.example/api" }]] as const) {
    const broken = await call(name, args);
    assert.equal(broken.isError, true, name);
    assert.match(text(broken), /\.catalogs\.json is not a JSON list/, name);
  }
  assert.equal(await fs.readFile(catalogsFile, "utf-8"), "{ half written", "a hand-edited file is never overwritten");
} finally {
  await client.close();
}

console.log("ok: catalog title read, busy, redirect, unreachable and non-STAC told apart, add and remove saved, https only, broken list file kept");
