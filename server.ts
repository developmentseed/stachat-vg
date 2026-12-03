import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  DEFAULT_CATALOG,
  fetchCatalogTitle,
  findCatalog,
  listCatalogsText,
  normalizeUrl,
  readCatalogs,
  updateCatalogs,
} from "./catalogs.ts";
import { lineOf, SLOW_DOWN, summaryOf } from "./summaries.ts";

function reply(tool: string, modelText: string): CallToolResult {
  console.error(`tool=${tool} model_chars=${modelText.length}`);
  return { content: [{ type: "text", text: modelText }] };
}

function fail(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "stachat", version: "0.0.0" });

  server.registerTool(
    "search_collections",
    {
      title: "Search datasets",
      description:
        "Find datasets by keyword in a saved catalog, NASA VEDA when none is named. Best match first, with ids, date ranges and areas. Shows nothing to the user. Use one or two short keywords (e.g. 'no2', 'fire', 'precipitation').",
      inputSchema: {
        query: z.string().max(200).describe("One or two keywords"),
        catalog: z.string().max(500).optional().describe("Saved catalog address or words from its title. Leave out for VEDA"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, catalog: wanted }): Promise<CallToolResult> => {
      const catalog = await findCatalog(wanted);
      if (typeof catalog === "string") return fail(catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail(read);
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = read.collections
        .map((c) => {
          const text = `${c.id} ${c.title} ${c.text}`.toLowerCase();
          return { c, score: words.filter((w) => text.includes(w)).length };
        })
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6)
        .map((h) => h.c);
      if (hits.length === 0) {
        return reply("search_collections", `No datasets in ${catalog.title} match "${query}". Try other keywords.${read.notes}`);
      }
      return reply(
        "search_collections",
        `In ${catalog.title}:${read.notes}\n${hits.map(lineOf).join("\n")}\nPick the best one and a date yourself, show it, then name the others in one sentence. For a place, prefer a Global dataset: a regional area can be the box around a few small sites, with no data in between.`,
      );
    },
  );

  server.registerTool(
    "list_catalogs",
    {
      title: "List STAC catalogs",
      description: "List the STAC catalogs the user can explore: the default one plus any they added.",
      annotations: { readOnlyHint: true },
    },
    async (): Promise<CallToolResult> => reply("list_catalogs", listCatalogsText(await readCatalogs())),
  );

  if (!process.env.STACHAT_FIXED_CATALOGS) {
    server.registerTool(
      "add_catalog",
      {
        title: "Add a STAC catalog",
        description:
          "Save a public STAC catalog address so the user can explore it later. Checks that the address answers as a STAC catalog. Only call it with an address the user gave.",
        inputSchema: {
          url: z.url({ protocol: /^https$/, normalize: true }).max(500).describe("Catalog root or STAC API landing page, https only"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ url }): Promise<CallToolResult> => {
        const address = normalizeUrl(url);
        const catalogs = await readCatalogs();
        if (address === DEFAULT_CATALOG.url || catalogs.some((c) => c.url === address)) {
          return reply("add_catalog", `Already saved.\n${listCatalogsText(catalogs)}`);
        }
        const found = await fetchCatalogTitle(address);
        if (found === "busy") return fail(SLOW_DOWN);
        if (found === "unreachable") return fail(`Could not connect to ${address} (DNS, TLS or network failure). Nothing saved.`);
        if (found === "redirected") return fail(`${address} redirects to another address. Ask the user for the final address. Nothing saved.`);
        if (!found) return fail(`${address} did not answer as a STAC catalog (no stac_version and links). Nothing saved.`);
        const next = await updateCatalogs((current) =>
          current.some((c) => c.url === address) ? current : [...current, { url: address, title: found.title }],
        );
        return reply("add_catalog", `Saved "${found.title}".\n${listCatalogsText(next)}`);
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
        let removed = false;
        const next = await updateCatalogs((current) => {
          const kept = current.filter((c) => c.url !== address);
          removed = kept.length < current.length;
          return kept;
        });
        if (!removed) return fail(`${address} is not saved.\n${listCatalogsText(next)}`);
        return reply("remove_catalog", `Removed.\n${listCatalogsText(next)}`);
      },
    );
  }

  return server;
}
