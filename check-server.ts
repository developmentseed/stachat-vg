import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const stdio = new Client({ name: "check", version: "0.0.0" });
await stdio.connect(new StdioClientTransport({ command: process.execPath, args: ["main.ts", "--stdio"] }));
assert.equal(stdio.getServerVersion()?.name, "stachat", "stdio transport answers");
await stdio.close();

const port = "3992";
const server = spawn(process.execPath, ["main.ts"], { env: { ...process.env, PORT: port }, stdio: ["ignore", "ignore", "pipe"] });
await new Promise<void>((resolve) => server.stderr.on("data", (d) => String(d).includes(`:${port}/mcp`) && resolve()));
const http = new Client({ name: "check", version: "0.0.0" });
await http.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
assert.equal(http.getServerVersion()?.name, "stachat", "HTTP transport answers");
await http.close();
server.kill();

console.log("ok: stdio and HTTP transports answer as stachat");
