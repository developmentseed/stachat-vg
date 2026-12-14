import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const dataDir = mkdtempSync(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const { createServer } = await import("../src/server.ts");
const { VEDA_TILER } = await import("../src/preview.ts");

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);

const { tools } = await client.listTools();
JSON.stringify(tools, (key, value) => {
  assert.ok(key !== "prefixItems" && !(key === "items" && Array.isArray(value)), "no tool schema lists array items by position, as z.tuple does");
  return value;
});
const uri = (tools.find((t) => t.name === "open_view")?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
assert.ok(uri, "open_view names its view resource");

if (existsSync(path.join(import.meta.dirname, "..", "dist", "view.html"))) {
  const [content] = (await client.readResource({ uri })).contents;
  assert.ok("text" in content && content.text.startsWith("<!DOCTYPE html>"), "the view resource is the built HTML");
  assert.ok(content.text.includes(`${VEDA_TILER}/`), "the view draws tiles only from the tiler the server previews with");
  assert.ok(!content.text.includes("--lightningcss-"), "the build keeps light-dark() native, its lowered form needs a CSS color-scheme the view does not set");
  const csp = (content._meta?.ui as { csp?: { connectDomains?: string[]; resourceDomains?: string[] } }).csp;
  assert.equal(csp?.connectDomains, undefined, "the view connects to no address, it reaches the server through the host");
  assert.ok(csp?.resourceDomains?.includes(new URL(VEDA_TILER).origin), "the view may load the tiler's tiles");
  console.log("ok: no tool schema lists array items by position, open_view links the view, the view resource returns HTML that uses the server's tiler and native light-dark(), may load its tiles and connects nowhere");
} else {
  await assert.rejects(client.readResource({ uri }), /npm run build/, "an unbuilt view fails with a hint");
  console.log("skipped the HTML read: the view is not built, run npm run build first");
}
await client.close();
