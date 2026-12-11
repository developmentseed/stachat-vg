import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const parentDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
const dataDir = path.join(parentDir, "not-created-yet");
process.env.STACHAT_DATA_DIR = dataDir;
const { updateCatalogs } = await import("./catalogs.ts");
const { createServer } = await import("./server.ts");
const { SLOW_DOWN } = await import("./summaries.ts");
const { serveEvents } = await import("./events.ts");
const { createMcpExpressApp } = await import("@modelcontextprotocol/sdk/server/express.js");

const collection = (id: string) => ({ type: "Collection", id, title: id.toUpperCase(), description: `${id} data`, links: [] });
const routes: Record<string, unknown> = {
  "/catalog.json": { type: "Catalog", links: [{ rel: "child", href: "burn/collection.json" }] },
  "/burn/collection.json": collection("burn"),
  "/other.json": { type: "Catalog", links: [{ rel: "child", href: "a/collection.json" }, { rel: "child", href: "b/collection.json" }] },
  "/a/collection.json": collection("a"),
  "/b/collection.json": collection("b"),
};
const busy = new Set<string>();
let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  if (busy.has(req.url ?? "")) return res.writeHead(503, { "retry-after": "0" }).end();
  const body = routes[req.url ?? ""];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const local = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/catalog.json`, title: "Local test" };
const otherCatalog = { url: local.url.replace("catalog.json", "other.json"), title: "Other test" };
await updateCatalogs(() => [local, otherCatalog]);

const eventsApp = createMcpExpressApp({ host: "127.0.0.1" });
serveEvents(eventsApp);
const events = eventsApp.listen(0, "127.0.0.1");
await new Promise((resolve) => events.on("listening", resolve));
const eventsOrigin = `http://127.0.0.1:${(events.address() as { port: number }).port}`;

async function listen(url: string) {
  const stop = new AbortController();
  const reader = (await fetch(url, { signal: stop.signal })).body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await next(), ": open\n\n");
  return { next, close: () => stop.abort() };
}

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer(eventsOrigin).connect(serverSide), client.connect(clientSide)]);
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;
const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;
const open = async () => {
  const opened = await call("open_view", { catalog: "local" });
  return { opened, session: (opened.structuredContent as { session: string }).session };
};
const sessionFile = (session: string) => path.join(dataDir, `.session-${session}.json`);
const guess = () => randomBytes(10).toString("hex");

try {
  for (const session of ["", "../.catalogs", guess()]) {
    const refused = await call("get_selection", { session });
    assert.equal(refused.isError, true, `refuses session "${session}"`);
    assert.match(text(refused), /Copy it exactly from the open_view result/);
  }

  const { opened, session } = await open();
  assert.match(session, /^[0-9a-f]{20}$/, "a session id is 80 random bits in 20 hex characters");
  assert.match(text(opened), new RegExp(`^session: ${session}\\nCopy this id exactly .*\\nThe view shows the summary and the 1 collections of Local test`), "the id stands on its own line");
  const miscopied = `${session.slice(0, 14)}${guess().slice(0, 8)}`;
  const logged: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...line) => logged.push(line);
  const refused = await call("get_selection", { session: miscopied }).finally(() => {
    console.error = consoleError;
  });
  assert.equal(refused.isError, true, "a right head with an invented, too long tail is refused");
  assert.deepEqual(logged, [[`tool=get_selection failed model_chars=${text(refused).length}`]], "a failed call logs its tool and the length of its text, not the text");
  assert.match(text(refused), /20 characters.*Copy it exactly from the open_view result in this chat and call this tool again/, "and told to copy the id again");
  assert.equal((await fetch(`${eventsOrigin}/events?session=${miscopied}`)).status, 404, "the event stream wants the exact id");
  assert.equal((await call("get_selection", { session: guess() })).isError, true, "a well-formed guess does not get in");
  assert.doesNotMatch(text(opened), /global|Most frequent/, "the reply leaves the summary to the view");
  assert.match(text(opened), /Write one short sentence, not the summary\. If the user sees no view, call search_collections without a query\.$/, "and points a host with no view at the text summary");
  assert.ok(text(opened).length < 450, "the reply stays short");
  const overview = { start: null, end: null, global: 0, regional: 0, unknown: 1, words: [["burn", 1]] };
  assert.deepEqual(
    opened.structuredContent,
    {
      session,
      catalog: local,
      collections: [{ id: "burn", title: "BURN", bbox: null, start: null, end: null }],
      overview,
      events: `${eventsOrigin}/events?session=${session}`,
    },
    "lists the catalog's collections and its summary with nothing picked, and the view's event stream",
  );

  assert.match(text(await call("get_selection", { session })), /Nothing selected yet/);
  await call("report_selection", { session, collection: "burn" });
  assert.equal(text(await call("get_selection", { session })), "In Local test, the user picked burn: BURN. No dates. Area unknown.");
  assert.match(text(await call("report_selection", { session, collection: "../catalog.json" })), /has no collection/, "the view picks only collections of the session's catalog");
  const quick = await Promise.all([0, 1, 2].map(() => call("report_selection", { session, collection: "burn" })));
  assert.ok(quick.every((r) => !r.isError), "quick picks in one process all save");
  await call("report_selection", { session });
  assert.match(text(await call("get_selection", { session })), /Nothing selected yet/, "going back to the list clears the pick");

  assert.match(text(await call("search_collections", { query: "burn", session })), /^In Local test:/, "searches the session's catalog");
  assert.match(text(await call("search_collections", { query: "burn", session: guess() })), /Copy it exactly from the open_view result/);

  const description = async () => ((await call("describe_collection", { session, id: "burn" })).structuredContent as { description: string }).description;
  const card = await call("describe_collection", { session, id: "burn" });
  assert.equal(card.isError, undefined);
  assert.equal((card.structuredContent as { description: string }).description, "burn data", "describes a collection of the session's catalog");
  assert.match(text(await call("describe_collection", { session, id: "../catalog.json" })), /has no collection/, "an unknown id is refused");
  assert.match(text(await call("describe_collection", { session: guess(), id: "burn" })), /Copy it exactly from the open_view result/);
  const beforeCards = requests;
  routes["/burn/collection.json"] = { ...collection("burn"), description: "burn data, revised" };
  busy.add("/burn/collection.json");
  for (let i = 0; i < 3; i++) assert.equal(await description(), "burn data", "a card is kept from the list read");
  assert.equal(requests, beforeCards, "so repeated cards send no request, even to a busy catalog");
  busy.clear();
  const cacheFile = path.join(dataDir, ".summary-index.json");
  const kept = JSON.parse(await fs.readFile(cacheFile, "utf-8"));
  kept[local.url].at = Date.now() - 25 * 3_600_000;
  await fs.writeFile(cacheFile, JSON.stringify(kept));
  assert.equal(await description(), "burn data, revised", "a change is picked up when the list is read again");
  routes["/burn/collection.json"] = collection("burn");
  const old = { [local.url]: { at: Date.now(), truncated: false, collections: [{ id: "burn", title: "BURN", bbox: null, start: null, end: null, text: "" }] } };
  await fs.writeFile(cacheFile, JSON.stringify(old));
  assert.equal(await description(), "burn data", "a cache entry without addresses is read again");
  assert.match(await fs.readFile(cacheFile, "utf-8"), /"href":"http/, "and rewritten with them");
  const noCards = { [local.url]: { ...old[local.url], collections: [{ ...old[local.url].collections[0], href: "http://localhost/burn/collection.json" }] } };
  await fs.writeFile(cacheFile, JSON.stringify(noCards));
  assert.equal(await description(), "burn data", "a cache entry without cards is read again");
  await fs.rm(cacheFile);

  const preview = await call("preview_collection", { session, id: "burn" });
  assert.equal(text(preview), "The collection links no item this server can read, so there is no file to draw.");
  assert.deepEqual(preview.structuredContent, { available: false, reason: text(preview) }, "a collection that cannot be drawn says why");
  assert.match(text(await call("preview_collection", { session, id: "nope" })), /has no collection/, "previews only collections of the session's catalog");
  assert.equal((await call("preview_collection", { session, id: "burn", datetime: "2020-03-01T00:00:00Z" })).isError, true, "a day is a plain date");
  assert.match(text(await call("preview_collection", { session: guess(), id: "burn" })), /Copy it exactly from the open_view result/);

  const update = (args: Record<string, unknown>) => call("update_view", { session, ...args });
  assert.match(text(await update({})), /Give what changes/);
  assert.match(text(await update({ collection: "nope" })), /has no collection "nope"/, "an unknown collection is refused");
  assert.match(text(await update({ collection: "burn" })), new RegExp(`No view in this chat is listening\\. Call open_view once with session "${session}".+do not open more views`), "says when no view listens, once");
  assert.match(text(await update({ datetime: "2020-03-01" })), /No collection is shown/, "a day alone needs a collection, and a failed send saved none");
  assert.equal((await update({ collection: "burn", datetime: "2020-02-30" })).isError, true, "an impossible day is refused");
  const view = await listen((opened.structuredContent as { events: string }).events);
  assert.match(text(await update({ collection: "burn", datetime: "2020-03-01" })), /^The view is on Local test, collection burn, day 2020-03-01\./);
  assert.deepEqual(JSON.parse((await view.next()).slice(6)), { catalog: local, collection: "burn", chose: true, datetime: "2020-03-01" }, "a named collection is marked as the chat's pick");
  await update({ bbox: [-10, 35, 30, 60] });
  assert.deepEqual(JSON.parse((await view.next()).slice(6)), { catalog: local, collection: "burn", bbox: [-10, 35, 30, 60] }, "an area alone keeps the collection");
  const reopened = (await call("open_view", { session })).structuredContent as { session: string; catalog: unknown; collection?: string; events: string };
  assert.deepEqual([reopened.session, reopened.catalog, reopened.collection], [session, local, "burn"], "a reopened view keeps the session's catalog and collection");
  assert.match(reopened.events, new RegExp(`/events\\?session=${session}$`), "and listens to the same session");
  const listed = (await call("list_collections", { session })).structuredContent as { catalog: unknown; collections: Record<string, unknown>[]; overview: unknown };
  assert.deepEqual(listed.catalog, local, "the view lists the session's catalog");
  assert.deepEqual(listed.overview, overview, "with its summary, so the summary follows a catalog switch");
  assert.deepEqual(Object.keys(listed.collections[0]).sort(), ["bbox", "end", "id", "start", "title"], "in the shape open_view sends");
  assert.match(text(await call("list_collections", { session: guess() })), /Copy it exactly from the open_view result/);
  await update({ catalog: "other" });
  assert.deepEqual(JSON.parse((await view.next()).slice(6)), { catalog: otherCatalog }, "a catalog switch clears the collection");
  assert.match(text(await update({ datetime: "2020-03-01" })), /No collection is shown/);
  view.close();

  const again = await call("open_view", { catalog: "local", session });
  assert.equal((again.structuredContent as { session: string }).session, session, "a second open_view keeps the chat's session");
  assert.match(text(again), /A view was already open in this chat, so call update_view/);

  const other = await open();
  assert.notEqual(other.session, session);
  assert.match(text(await call("get_selection", { session: other.session })), /Nothing selected yet/, "sessions kept apart");

  const picks = (await call("open_view", { catalog: "other" })).structuredContent as { session: string; events: string };
  const picksView = await listen(picks.events);
  await call("update_view", { session: picks.session, collection: "a" });
  await picksView.next();
  await call("report_selection", { session: picks.session, collection: "b" });
  assert.match(text(await call("update_view", { session: picks.session, datetime: "2020-03-01" })), /^The view is on Other test, collection b, day 2020-03-01\./, "after the user picks b, a day alone applies to b");
  assert.deepEqual(JSON.parse((await picksView.next()).slice(6)), { catalog: otherCatalog, collection: "b", datetime: "2020-03-01" }, "and the view is not told to pick again");
  assert.equal(((await call("open_view", { session: picks.session })).structuredContent as { collection?: string }).collection, "b", "a reopened view comes back on the user's pick");
  await call("report_selection", { session: picks.session });
  assert.match(text(await call("update_view", { session: picks.session, datetime: "2020-03-01" })), /No collection is shown/, "back to the list leaves no collection for a day alone");
  picksView.close();

  await fs.rm(cacheFile);
  routes["/catalog.json"] = { type: "Catalog", links: [{ rel: "child", href: "burn/collection.json" }, { rel: "child", href: "rain/collection.json" }] };
  busy.add("/rain/collection.json");
  assert.equal(text(await call("describe_collection", { session, id: "rain" })), SLOW_DOWN, "a collection missing from a partly refused read says busy");
  busy.clear();

  const dayAgo = new Date(Date.now() - 25 * 3_600_000);
  await fs.utimes(sessionFile(session), dayAgo, dayAgo);
  assert.match(text(await call("get_selection", { session })), /Copy it exactly from the open_view result/, "an idle session expires");
  await open();
  await assert.rejects(fs.stat(sessionFile(session)), "the next open_view removes expired sessions");
  await assert.rejects(fs.stat(path.join(dataDir, `.selection-${session}.txt`)), "and their selection");
} finally {
  await client.close();
  server.close();
  events.close();
  await fs.rm(parentDir, { recursive: true });
}

console.log("ok: open_view starts a session on a catalog in a data folder that did not exist yet, a pick in the view stored as the session's collection and read, session's catalog searched, collection card described, update_view sent to the open view, the session's catalog listed for the view, unknown and expired sessions refused and removed");
