import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);

const { tools } = await client.listTools();
const uri = (tools.find((t) => t.name === "open_view")?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
assert.ok(uri, "open_view names its view resource");

if (existsSync(path.join(import.meta.dirname, "..", "dist", "view.html"))) {
  const [content] = (await client.readResource({ uri })).contents;
  assert.ok("text" in content && content.text.startsWith("<!DOCTYPE html>"), "the view resource is the built HTML");
  const csp = (content._meta?.ui as { csp?: { connectDomains?: string[]; resourceDomains?: string[] } }).csp;
  assert.equal(csp?.connectDomains, undefined, "the view connects to no address, it reaches the server through the host");
  assert.ok(csp?.resourceDomains?.includes("https://openveda.cloud"), "the view may load the tiler's tiles");
  console.log("ok: open_view links the view, the view resource returns HTML that may load tiles and connects nowhere");
} else {
  await assert.rejects(client.readResource({ uri }), /npm run build/, "an unbuilt view fails with a hint");
  console.log("skipped the HTML read: the view is not built, run npm run build first");
}
await client.close();
