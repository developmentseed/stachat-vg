import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  type Catalog,
  DEFAULT_CATALOG,
  fetchCatalogTitle,
  findCatalog,
  listCatalogsText,
  normalizeUrl,
  readCatalogs,
  updateCatalogs,
} from "./catalogs.ts";
import { previewFor } from "./preview.ts";
import {
  clearAway,
  dropUpdate,
  NO_SESSION,
  readSelection,
  readSession,
  readUpdates,
  saveSeen,
  saveSelection,
  saveSession,
  saveUpdate,
  seenBy,
  startSession,
} from "./sessions.ts";
import { lineOf, overviewFacts, overviewOf, SLOW_DOWN, summaryOf } from "./summaries.ts";

const INSTRUCTIONS = `Explore STAC catalogs, NASA VEDA by default, in one view per chat.
To summarize a catalog, call open_view. The view shows the summary, so write one short sentence. If the user sees no view, call search_collections without a query for the summary as text.
open_view opens the view on one catalog and returns a session id. Copy it exactly as session into every later tool call in this chat. With the session, search_collections searches the catalog the view is on.
After that, change what the view shows only with update_view, never with a second open_view: another collection, day, area or saved catalog.
If a tool says the session is unknown or expired, do what its reply says.
Picks in the view do not send chat messages. When the user writes after picking something, call get_selection to read what they picked, unless it is already in your context.`;

const VIEW_URI = "ui://stachat/view.html";
const VIEW_FILE = fileURLToPath(new URL("dist/view.html", import.meta.url));

const SESSION = z.string().max(100).describe("Session id from the open_view result, 20 characters, copied exactly");
// Not z.tuple: its JSON Schema has `prefixItems` and no `items`, which the Claude API rejects.
const BBOX = z
  .array(z.number().min(-180).max(180))
  .length(4)
  .refine(([, south, , north]) => Math.abs(south) <= 90 && Math.abs(north) <= 90 && south <= north, "Latitude out of range");

type Tool =
  | "search_collections"
  | "open_view"
  | "update_view"
  | "report_selection"
  | "describe_collection"
  | "preview_collection"
  | "list_collections"
  | "poll_view"
  | "get_selection"
  | "list_catalogs"
  | "add_catalog"
  | "remove_catalog";

function reply(tool: Tool, modelText: string): CallToolResult {
  console.error(`tool=${tool} model_chars=${modelText.length}`);
  return { content: [{ type: "text", text: modelText }] };
}

function fail(tool: Tool, text: string): CallToolResult {
  console.error(`tool=${tool} failed model_chars=${text.length}`);
  return { content: [{ type: "text", text }], isError: true };
}

const listing = <T extends { text: string; href: string; detail: unknown }>(catalog: Catalog, collections: T[]) => ({
  catalog,
  collections: collections.map(({ text, href, detail, ...c }) => c),
});

export function createServer(): McpServer {
  const server = new McpServer({ name: "stachat", version: "0.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "search_collections",
    {
      title: "Search or summarize datasets",
      description:
        "Without a query, says what a catalog holds: how many datasets, time span, global or regional, frequent title words. Use it for a summary only when the user sees no view. With one or two short keywords (e.g. 'no2', 'fire'), finds datasets, best match first, with ids, date ranges and areas. Works on the catalog the chat's view is on, or a saved catalog, NASA VEDA when none is named. Shows nothing to the user.",
      inputSchema: {
        query: z.string().max(200).optional().describe("One or two keywords. Leave out for an overview of the catalog"),
        session: SESSION.optional().describe("Session id from open_view, copied exactly, to search the catalog its view is on. Leave out before a view is open"),
        catalog: z.string().max(500).optional().describe("Saved catalog address or words from its title. Leave out for VEDA or when passing a session"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, session, catalog: wanted }): Promise<CallToolResult> => {
      const state = session === undefined ? null : await readSession(session);
      if (session !== undefined && !state) return fail("search_collections", NO_SESSION);
      const catalog = await findCatalog(state?.catalog ?? wanted);
      if (typeof catalog === "string") return fail("search_collections", catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail("search_collections", read);
      const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        return reply(
          "search_collections",
          `${catalog.title} has ${read.collections.length} collections.${read.notes} ${overviewOf(read.collections)}\nSearch with a keyword for ids and dates.`,
        );
      }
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

  registerAppTool(
    server,
    "open_view",
    {
      title: "Open the view",
      description:
        "Open the one view of this chat on a catalog, with the catalog's summary and its collections listed for the user to pick from. Call it once per chat. It returns the session id for every later call. To change what an open view shows, call update_view instead.",
      inputSchema: {
        catalog: z.string().max(500).optional().describe("Saved catalog address or words from its title. Leave out for VEDA"),
        session: SESSION.optional().describe("Leave out. Only set when this chat already has a session"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: { ui: { resourceUri: VIEW_URI } },
    },
    async ({ catalog: wanted, session: given }): Promise<CallToolResult> => {
      const known = given === undefined ? null : await readSession(given);
      const catalog = await findCatalog(wanted ?? known?.catalog);
      if (typeof catalog === "string") return fail("open_view", catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail("open_view", read);
      const already = given !== undefined && known !== null;
      const session = already ? given : await startSession(catalog.url);
      const collection = known?.catalog === catalog.url ? known.collection : undefined;
      if (already) await saveSession(session, { catalog: catalog.url, collection });
      return {
        ...reply(
          "open_view",
          `session: ${session}\nCopy this id exactly as session into every later tool call in this chat.\n${already ? "A view was already open in this chat, so call update_view next time. " : ""}The view shows the summary and the ${read.collections.length} collections of ${catalog.title}.${read.notes} The user can pick one in it. When they ask about the one they picked, call get_selection. Write one short sentence, not the summary. If the user sees no view, call search_collections without a query.`,
        ),
        structuredContent: {
          session,
          ...listing(catalog, read.collections),
          overview: overviewFacts(read.collections),
          ...(collection && { collection }),
          version: (await readUpdates(session)).version,
        },
      };
    },
  );

  server.registerTool(
    "update_view",
    {
      title: "Update the open view",
      description:
        "Change what the chat's open view shows instead of opening a new one. Give only what changes: a collection id from search_collections, a day, an area to zoom to, or another saved catalog to list. A day or an area alone applies to the collection already shown.",
      inputSchema: {
        session: SESSION,
        catalog: z.string().max(500).optional().describe("Another saved catalog to switch to: its address or words from its title"),
        collection: z.string().max(200).optional().describe("Collection id from search_collections"),
        datetime: z.iso.date().optional().describe("Day to show, YYYY-MM-DD"),
        bbox: BBOX.optional().describe("[west, south, east, north] to zoom to, from your own knowledge"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ session, catalog: wanted, collection, datetime, bbox }): Promise<CallToolResult> => {
      const state = await readSession(session);
      if (!state) return fail("update_view", NO_SESSION);
      if (!wanted && !collection && !datetime && !bbox) return fail("update_view", "Give what changes: a catalog, collection, datetime or bbox.");
      const catalog = await findCatalog(wanted ?? state.catalog);
      if (typeof catalog === "string") return fail("update_view", catalog);
      const id = collection ?? (catalog.url === state.catalog ? state.collection : undefined);
      if ((datetime || bbox) && !id) return fail("update_view", "No collection is shown in the view. Give the collection with the day or area.");
      if (collection) {
        const read = await summaryOf(catalog);
        if (typeof read === "string") return fail("update_view", read);
        if (!read.collections.some((c) => c.id === collection)) {
          return fail("update_view", read.refused ? SLOW_DOWN : `${catalog.title} has no collection "${collection}". Call search_collections for its ids.`);
        }
      }
      await saveSession(session, { catalog: catalog.url, collection: id });
      const version = await saveUpdate(session, { catalog, collection: id, ...(collection && { chose: true }), datetime, bbox });
      const seen = await seenBy(session, version);
      if (seen === null) {
        await saveSession(session, state);
        await dropUpdate(session, version);
        return fail(
          "update_view",
          `No view in this chat is listening. Call open_view once with session "${session}", then update_view again. If that fails too, do not open more views. Tell the user the view in this app cannot follow the chat.`,
        );
      }
      const shown = [catalog.title, id && `collection ${id}`, datetime && `day ${datetime}`, bbox && `zoomed to [${bbox.join(", ")}]`].filter(Boolean).join(", ");
      if (seen.away) {
        return reply(
          "update_view",
          `The view is paused or off screen. It will show ${shown} once the user clicks it or brings it back on screen. Tell the user that in one short sentence.`,
        );
      }
      if (seen.version < version) {
        return reply(
          "update_view",
          `The view has not picked this up yet. It will show ${shown} as soon as it is on screen. If the user says the view is gone, call open_view once with session "${session}". Write one short sentence.`,
        );
      }
      return reply("update_view", `The view is on ${shown}. Write one short sentence.`);
    },
  );

  registerAppTool(
    server,
    "report_selection",
    {
      title: "Report a selection",
      description: "Make the collection the user picked in the view the session's collection, or clear it when they go back to the list. Called by the view.",
      inputSchema: { session: SESSION, collection: z.string().max(200).optional() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ session, collection }): Promise<CallToolResult> => {
      const state = await readSession(session);
      if (!state) return fail("report_selection", NO_SESSION);
      let selection = "";
      if (collection !== undefined) {
        const catalog = await findCatalog(state.catalog);
        if (typeof catalog === "string") return fail("report_selection", catalog);
        const read = await summaryOf(catalog);
        if (typeof read === "string") return fail("report_selection", read);
        const picked = read.collections.find((c) => c.id === collection);
        if (!picked) return fail("report_selection", read.refused ? SLOW_DOWN : `${catalog.title} has no collection with this id.`);
        selection = `In ${catalog.title}, the user picked ${lineOf(picked)}`;
      }
      await saveSession(session, { catalog: state.catalog, collection });
      await saveSelection(session, selection);
      return reply("report_selection", "saved");
    },
  );

  registerAppTool(
    server,
    "describe_collection",
    {
      title: "Describe a collection",
      description: "Card detail for one collection of the session's catalog. Called by the view.",
      inputSchema: { session: SESSION, id: z.string().max(200) },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ session, id }): Promise<CallToolResult> => {
      const state = await readSession(session);
      if (!state) return fail("describe_collection", NO_SESSION);
      const catalog = await findCatalog(state.catalog);
      if (typeof catalog === "string") return fail("describe_collection", catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail("describe_collection", read);
      const detail = read.collections.find((c) => c.id === id)?.detail;
      if (!detail) return fail("describe_collection", read.refused ? SLOW_DOWN : `${catalog.title} has no collection with this id.`);
      return { ...reply("describe_collection", `Card for ${id} of ${catalog.title}.`), structuredContent: detail };
    },
  );

  registerAppTool(
    server,
    "preview_collection",
    {
      title: "Preview a collection",
      description: "Tile settings to draw one collection of the session's catalog on the map, for a day and an optional area. Called by the view.",
      inputSchema: { session: SESSION, id: z.string().max(200), datetime: z.iso.date().optional(), bbox: BBOX.optional() },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ session, id, datetime, bbox }): Promise<CallToolResult> => {
      const state = await readSession(session);
      if (!state) return fail("preview_collection", NO_SESSION);
      const catalog = await findCatalog(state.catalog);
      if (typeof catalog === "string") return fail("preview_collection", catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail("preview_collection", read);
      const href = read.collections.find((c) => c.id === id)?.href;
      if (!href) return fail("preview_collection", read.refused ? SLOW_DOWN : `${catalog.title} has no collection with this id.`);
      const preview = await previewFor(catalog.url, href, id, datetime, bbox, { fromFile: catalog.url !== DEFAULT_CATALOG.url });
      const text = preview.available ? [`${id} drawn for ${preview.datetime}.`, ...preview.notes].join(" ") : preview.reason;
      return { ...reply("preview_collection", text), structuredContent: preview };
    },
  );

  registerAppTool(
    server,
    "list_collections",
    {
      title: "List a catalog's collections",
      description: "The collections of the session's catalog, for the view to list after update_view switches catalogs. Called by the view.",
      inputSchema: { session: SESSION },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ session }): Promise<CallToolResult> => {
      const state = await readSession(session);
      if (!state) return fail("list_collections", NO_SESSION);
      const catalog = await findCatalog(state.catalog);
      if (typeof catalog === "string") return fail("list_collections", catalog);
      const read = await summaryOf(catalog);
      if (typeof read === "string") return fail("list_collections", read);
      return { ...reply("list_collections", `${read.collections.length} collections of ${catalog.title}.`), structuredContent: { ...listing(catalog, read.collections), overview: overviewFacts(read.collections) } };
    },
  );

  registerAppTool(
    server,
    "poll_view",
    {
      title: "Poll for a view update",
      description: "The session's recent update_view changes, each with its version, for the view to apply in order. The view passes the version it has applied, and away when it stops polling for a while. Called by the view.",
      inputSchema: { session: SESSION, seen: z.number().int().min(0).optional(), away: z.boolean().optional() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ session, seen, away = false }): Promise<CallToolResult> => {
      if (!(await readSession(session))) return fail("poll_view", NO_SESSION);
      if (seen !== undefined) await saveSeen(session, { version: seen, away });
      else await clearAway(session);
      return { content: [{ type: "text", text: "polled" }], structuredContent: await readUpdates(session) };
    },
  );

  registerAppResource(server, "STAC catalog view", VIEW_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => {
    const html = await fs.readFile(VIEW_FILE, "utf-8").catch(() => {
      throw new Error(`The view is not built, ${VIEW_FILE} is missing. Run npm run build.`);
    });
    return {
      contents: [
        {
          uri: VIEW_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: { ui: { csp: { resourceDomains: ["https://server.arcgisonline.com", "https://openveda.cloud"] } } },
        },
      ],
    };
  });

  server.registerTool(
    "get_selection",
    {
      title: "Read the user's selection",
      description: "Read what the user last picked in the view. Call it when the user sends a message after picking something.",
      inputSchema: { session: SESSION },
      annotations: { readOnlyHint: true },
    },
    async ({ session }): Promise<CallToolResult> => {
      if (!(await readSession(session))) return fail("get_selection", NO_SESSION);
      return reply("get_selection", (await readSelection(session)) || "Nothing selected yet. Ask the user to pick a collection in the view.");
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
        if (found === "busy") return fail("add_catalog", SLOW_DOWN);
        if (found === "unreachable") return fail("add_catalog", `Could not connect to ${address} (DNS, TLS or network failure). Nothing saved.`);
        if (found === "redirected") return fail("add_catalog", `${address} redirects to another address. Ask the user for the final address. Nothing saved.`);
        if (!found) return fail("add_catalog", `${address} did not answer as a STAC catalog (no stac_version and links). Nothing saved.`);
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
        if (address === DEFAULT_CATALOG.url) return fail("remove_catalog", "The default catalog cannot be removed.");
        let removed = false;
        const next = await updateCatalogs((current) => {
          const kept = current.filter((c) => c.url !== address);
          removed = kept.length < current.length;
          return kept;
        });
        if (!removed) return fail("remove_catalog", `${address} is not saved.\n${listCatalogsText(next)}`);
        return reply("remove_catalog", `Removed.\n${listCatalogsText(next)}`);
      },
    );
  }

  return server;
}
