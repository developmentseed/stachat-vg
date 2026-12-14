import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const dataDir = mkdtempSync(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;

const stdio = new Client({ name: "check", version: "0.0.0" });
await stdio.connect(new StdioClientTransport({ command: process.execPath, args: ["src/main.ts", "--stdio"], env: { STACHAT_DATA_DIR: dataDir } }));
assert.equal(stdio.getServerVersion()?.name, "stachat", "stdio transport answers");
await stdio.close();

let port = 0;

async function served(env: Record<string, string>, check: () => Promise<void>) {
  const server = spawn(process.execPath, ["src/main.ts"], { env: { ...process.env, ...env, PORT: "0" }, stdio: ["ignore", "ignore", "pipe"] });
  try {
    await new Promise<void>((resolve, reject) => {
      server.stderr.on("data", (d) => {
        const bound = /:(\d+)\/mcp/.exec(String(d));
        if (bound) {
          port = Number(bound[1]);
          resolve();
        }
      });
      server.on("exit", (code) => reject(new Error(`server exited with ${code} before listening`)));
    });
    await check();
  } finally {
    server.kill();
    await new Promise((resolve) => server.on("exit", resolve));
  }
}

async function connected(path: string) {
  const client = new Client({ name: "check", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${path}`)));
  return client;
}

const statusOf = (path: string, { method = "POST", host }: { method?: string; host?: string } = {}) =>
  new Promise<number>((resolve, reject) => {
    http
      .request({ host: "127.0.0.1", port, path, method, headers: host ? { host } : {} }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .on("error", reject)
      .end();
  });

await served({}, async () => {
  const client = await connected("/mcp");
  assert.equal(client.getServerVersion()?.name, "stachat", "HTTP transport answers");
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === "add_catalog"), "catalog tools are on by default");
  await client.close();
  assert.equal(await statusOf("/mcp", { method: "GET" }), 405, "POST only");
  assert.equal(await statusOf("/mcp", { host: "example.test" }), 403, "only local hosts by default");
});

await served({ MCP_PATH_TOKEN: "check-token", ALLOWED_HOSTS: "example.test, 127.0.0.1", STACHAT_FIXED_CATALOGS: "1" }, async () => {
  const client = await connected("/mcp/check-token");
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).filter((name) => name.endsWith("_catalog")), [], "no tool changes the catalog list");
  await client.close();
  assert.equal(await statusOf("/mcp"), 404, "the bare path is gone when a token is set");
  assert.equal(await statusOf("/mcp/CHECK-TOKEN"), 404, "the token matches only in its own letter case");
  assert.equal(await statusOf("/MCP/check-token"), 404, "the path matches only in lower case");
  assert.equal(await statusOf("/mcp", { host: "example.test" }), 404, "a listed host passes the host check");
  assert.equal(await statusOf("/mcp", { host: "other.test" }), 403, "an unlisted host is refused");
});

console.log("ok: stdio and HTTP transports answer, path token, allowed hosts and fixed catalogs hold");
