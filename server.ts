import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { DEFAULT_CATALOG, fetchCatalogTitle, listCatalogsText, normalizeUrl, readCatalogs, writeCatalogs } from "./catalogs.ts";

const SLOW_DOWN =
  "The catalog asked us to slow down and still refused after waiting. Tell the user and do not call it again for a few minutes.";

// `content` is the short text the model reads, `structuredContent` the data a view reads.
function reply(tool: string, text: string, view: Record<string, unknown>): CallToolResult {
  console.error(`tool=${tool} model_chars=${text.length} view_chars=${JSON.stringify(view).length}`);
  return { content: [{ type: "text", text }], structuredContent: view };
}

function fail(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "stachat", version: "0.0.0" });

  server.registerTool(
    "list_catalogs",
    {
      title: "List STAC catalogs",
      description: "List the STAC catalogs the user can explore: the default one plus any they added.",
      annotations: { readOnlyHint: true },
    },
    async (): Promise<CallToolResult> => {
      const catalogs = await readCatalogs();
      return reply("list_catalogs", listCatalogsText(catalogs), { catalogs: [DEFAULT_CATALOG, ...catalogs] });
    },
  );

  server.registerTool(
    "add_catalog",
    {
      title: "Add a STAC catalog",
      description:
        "Save a public STAC catalog address so the user can explore it later. Checks that the address answers as a STAC catalog. Only call it with an address the user gave.",
      inputSchema: {
        url: z.string().regex(/^https:\/\/\S+$/).max(500).describe("Catalog root or STAC API landing page, https only"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ url }): Promise<CallToolResult> => {
      const address = normalizeUrl(url);
      const catalogs = await readCatalogs();
      if (address === DEFAULT_CATALOG.url || catalogs.some((c) => c.url === address)) {
        return reply("add_catalog", `Already saved.\n${listCatalogsText(catalogs)}`, {});
      }
      const found = await fetchCatalogTitle(address);
      if (found === "busy") return fail(SLOW_DOWN);
      if (!found) return fail(`${address} did not answer as a STAC catalog (no stac_version and links). Nothing saved.`);
      const next = [...catalogs, { url: address, title: found.title }];
      await writeCatalogs(next);
      return reply("add_catalog", `Saved "${found.title}".\n${listCatalogsText(next)}`, {});
    },
  );

  server.registerTool(
    "remove_catalog",
    {
      title: "Remove a STAC catalog",
      description: "Remove a catalog the user added. The default catalog cannot be removed.",
      inputSchema: {
        url: z.string().max(500).describe("Address exactly as list_catalogs shows it"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ url }): Promise<CallToolResult> => {
      const address = normalizeUrl(url);
      if (address === DEFAULT_CATALOG.url) return fail("The default catalog cannot be removed.");
      const catalogs = await readCatalogs();
      const next = catalogs.filter((c) => c.url !== address);
      if (next.length === catalogs.length) return fail(`${address} is not saved.\n${listCatalogsText(catalogs)}`);
      await writeCatalogs(next);
      return reply("remove_catalog", `Removed.\n${listCatalogsText(next)}`, {});
    },
  );

  return server;
}
