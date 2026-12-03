import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { shareEvents } from "./events.ts";
import { createServer } from "./server.ts";

if (process.argv.includes("--stdio")) {
  const eventsPort = parseInt(process.env.EVENTS_PORT ?? "3003", 10);
  await shareEvents(eventsPort);
  await createServer(`http://localhost:${eventsPort}`).connect(new StdioServerTransport());
} else {
  const { default: app } = await import("./app.ts");
  const port = parseInt(process.env.PORT ?? "3002", 10);
  const path = process.env.MCP_PATH_TOKEN ? "/mcp/<token>" : "/mcp";
  app.listen(port, "127.0.0.1", () => console.error(`stachat on http://127.0.0.1:${port}${path}`));
}
