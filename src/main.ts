import type { AddressInfo } from "node:net";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";

if (process.argv.includes("--stdio")) {
  await createServer().connect(new StdioServerTransport());
} else {
  const { default: app } = await import("./app.ts");
  const port = parseInt(process.env.PORT ?? "3002", 10);
  const path = process.env.MCP_PATH_TOKEN ? "/mcp/<token>" : "/mcp";
  const host = process.env.HOST || "127.0.0.1";
  const server = app.listen(port, host, (error?: Error) => {
    if (error) throw error;
    console.error(`stachat on http://${host}:${(server.address() as AddressInfo).port}${path}`);
  });
}
