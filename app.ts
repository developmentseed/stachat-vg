import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { serveEvents } from "./events.ts";
import { createServer } from "./server.ts";

const token = process.env.MCP_PATH_TOKEN;
if (token && !/^[\w-]+$/.test(token)) throw new Error("MCP_PATH_TOKEN takes only letters, digits, - and _");
const path = new RegExp(`^/mcp${token ? `/${token}` : ""}/?$`);

const allowedHosts = (process.env.ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);

const app = createMcpExpressApp({ host: "127.0.0.1", allowedHosts: allowedHosts.length ? allowedHosts : undefined });
serveEvents(app);

app.post(path, async (req, res) => {
  const protocol = req.get("x-forwarded-proto")?.split(",")[0].trim() === "https" ? "https" : req.protocol;
  const server = createServer(`${protocol}://${req.get("host")}`);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("MCP error:", error);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
});

// A GET would open a stream that no request ever ends: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#listening-for-messages-from-the-server
app.all(path, (_req, res) => {
  res.set("Allow", "POST").status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
});

export default app;
