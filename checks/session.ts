import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const parentDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(parentDir, { recursive: true, force: true }));
const dataDir = path.join(parentDir, "not-created-yet");
process.env.STACHAT_DATA_DIR = dataDir;
const { updateCatalogs } = await import("../src/catalogs.ts");
const { createServer } = await import("../src/server.ts");
const { SLOW_DOWN } = await import("../src/summaries.ts");

const collection = (id: string) => ({ type: "Collection", id, title: id.toUpperCase(), description: `${id} data`, links: [] });
const routes: Record<string, unknown> = {
  "/catalog.json": { type: "Catalog", links: [{ rel: "child", href: "burn/collection.json" }] },
  "/burn/collection.json": collection("burn"),
  "/other.json": { type: "Catalog", links: [{ rel: "child", href: "a/collection.json" }, { rel: "child", href: "b/collection.json" }] },
  "/a/collection.json": collection("a"),
  "/b/collection.json": collection("b"),
  "/fires.json": { type: "Catalog", links: [{ rel: "child", href: "fire/collection.json" }] },
  "/fire/collection.json": { ...collection("fire"), extent: { temporal: { interval: [["2021-08-15T00:00:00Z", "2021-10-01T00:00:00Z"]] } }, links: [{ rel: "items", href: "items" }] },
  "/fire/items": {
    features: [{ id: "fire-item", bbox: [1, 2, 3, 4], properties: { datetime: "2021-08-15T00:00:00Z" }, assets: { data: { href: "https://93.184.215.14/fire.tif", type: "image/tiff" } } }],
  },
};
const busy = new Set<string>();
let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  if (busy.has(req.url ?? "")) return res.writeHead(503, { "retry-after": "0" }).end();
  const body = routes[(req.url ?? "").split("?")[0]];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const local = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/catalog.json`, title: "Local test" };
const otherCatalog = { url: local.url.replace("catalog.json", "other.json"), title: "Other test" };
const fires = { url: local.url.replace("catalog.json", "fires.json"), title: "Fires test" };
await updateCatalogs(() => [local, otherCatalog, fires]);

const client = new Client({ name: "check", version: "0.0.0" });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;
type State = { catalog: string; collection?: string; datetime?: string; bbox?: number[]; compare?: { datetime: string }; version: number };
const poll = async (session: string, seen?: number) => (await call("poll_view", { session, seen })).structuredContent as State;
const unversioned = ({ version, ...rest }: State) => rest;

function follow(session: string) {
  let applied = 0;
  let latest: State | undefined;
  const polling = setInterval(async () => {
    const state = await poll(session, applied);
    if (state.version <= applied) return;
    applied = state.version;
    latest = state;
  }, 50);
  const next = async () => {
    while (!latest) await sleep(20);
    const state = latest;
    latest = undefined;
    return unversioned(state);
  };
  return { next, close: () => clearInterval(polling) };
}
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
  assert.equal((await call("poll_view", { session: miscopied })).isError, true, "a view's poll wants the exact id");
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
      state: { catalog: local.url, version: 1 },
    },
    "lists the catalog's collections and its summary with the view state, nothing picked",
  );

  assert.match(text(await call("get_selection", { session })), /Nothing selected yet/);
  await call("report_selection", { session, collection: "burn" });
  assert.equal(text(await call("get_selection", { session })), "In Local test, the view shows burn: BURN. No dates. Area unknown. The catalog cannot list this collection's items, so its dates are unknown. Description: burn data", "the model reads the catalog's description of the pick");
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

  const update = (args: Record<string, unknown>) => call("show_collection", { session, ...args });
  const list = (args: Record<string, unknown> = {}) => call("show_list", { session, ...args });
  assert.match(text(await update({})), /Give what changes.+call show_list/);
  assert.match(text(await update({ collection: "nope" })), /has no collection "nope"/, "an unknown collection is refused");
  assert.match(text(await update({ collection: "burn" })), new RegExp(`No view in this chat is listening\\. Call open_view once with session "${session}", it opens on this change\\..+do not open more views`), "says when no view listens, once");
  assert.match(text(await call("get_selection", { session })), /the view shows burn/, "the change stays in the state for a view that opens later");
  assert.equal((await update({ collection: "burn", datetime: "2020-02-30" })).isError, true, "an impossible day is refused");
  assert.equal((await update({ collection: "burn", bbox: [0, 10, 1, 5] })).isError, true, "an area with south above north is refused");
  const view = follow(session);
  assert.match(text(await update({ collection: "burn", datetime: "2020-03-01" })), /^The view is on Local test, collection burn, day 2020-03-01\./);
  assert.deepEqual(await view.next(), { catalog: local.url, collection: "burn", datetime: "2020-03-01" }, "the view gets the whole state");
  await update({ bbox: [-10, 35, 30, 60] });
  assert.deepEqual(await view.next(), { catalog: local.url, collection: "burn", datetime: "2020-03-01", bbox: [-10, 35, 30, 60] }, "an area alone keeps the collection and day");
  const reopened = (await call("open_view", { session })).structuredContent as { session: string; catalog: unknown; state: State };
  assert.deepEqual([reopened.session, reopened.catalog, unversioned(reopened.state)], [session, local, { catalog: local.url, collection: "burn", datetime: "2020-03-01", bbox: [-10, 35, 30, 60] }], "a reopened view keeps the session's state");
  assert.equal(reopened.state.version, (await poll(session)).version, "at its latest version");
  const listed = (await call("list_collections", { session })).structuredContent as { catalog: unknown; collections: Record<string, unknown>[]; overview: unknown };
  assert.deepEqual(listed.catalog, local, "the view lists the session's catalog");
  assert.deepEqual(listed.overview, overview, "with its summary, so the summary follows a catalog switch");
  assert.deepEqual(Object.keys(listed.collections[0]).sort(), ["bbox", "end", "id", "start", "title"], "in the shape open_view sends");
  assert.match(text(await call("list_collections", { session: guess() })), /Copy it exactly from the open_view result/);
  assert.match(text(await list()), /^The view is on Local test, its list of collections\./, "show_list goes back to the list of the current catalog");
  assert.deepEqual(await view.next(), { catalog: local.url }, "and clears the collection, day and area");
  assert.match(text(await call("get_selection", { session })), /Nothing selected yet/, "so nothing is selected after show_list");
  assert.match(text(await update({ datetime: "2020-03-01" })), /No collection is shown/);
  assert.match(text(await list({ catalog: "nope" })), /"nope" is not a saved catalog/, "an unknown catalog is refused");
  await list({ catalog: "other" });
  assert.deepEqual(await view.next(), { catalog: otherCatalog.url }, "a catalog switch clears the collection");
  assert.match(text(await update({ datetime: "2020-03-01" })), /No collection is shown/);
  const together = await Promise.all([update({ collection: "a" }), update({ collection: "b" })]);
  assert.ok(together.every((r) => /^The view is on Other test/.test(text(r))), "changes sent together are both seen by the view");
  assert.ok(["a", "b"].includes((await view.next()).collection ?? ""), "which ends on one of them");
  view.close();
  assert.match(
    text(await update({ collection: "a" })),
    new RegExp(`^The view has not picked this up yet\\. It will show Other test, collection a as soon as it is on screen\\. If the user says the view is gone, call open_view once with session "${session}"`),
    "a view that stopped polling gets the update later",
  );
  assert.deepEqual(unversioned(await poll(session)), { catalog: otherCatalog.url, collection: "a" }, "so the state keeps it");
  assert.equal(((await call("open_view", { session })).structuredContent as { state: State }).state.collection, "a", "and a reopened view opens on it");

  const again = await call("open_view", { catalog: "local", session });
  assert.equal((again.structuredContent as { session: string }).session, session, "a second open_view keeps the chat's session");
  assert.match(text(again), /A view was already open in this chat, so call show_collection or show_list/);

  const other = await open();
  assert.notEqual(other.session, session);
  assert.match(text(await call("get_selection", { session: other.session })), /Nothing selected yet/, "sessions kept apart");

  const picks = (await call("open_view", { catalog: "other" })).structuredContent as { session: string };
  const picksView = follow(picks.session);
  await call("show_collection", { session: picks.session, collection: "a" });
  await picksView.next();
  await call("report_selection", { session: picks.session, collection: "b" });
  await call("report_selection", { session: picks.session, collection: "b", datetime: "2020-04-01" });
  assert.equal(text(await call("get_selection", { session: picks.session })), "In Other test, the view shows b: B. No dates. Area unknown. The view is on day 2020-04-01. The catalog cannot list this collection's items, so its dates are unknown. Description: b data", "a day set in the view is part of the selection");
  assert.match(text(await call("show_collection", { session: picks.session, datetime: "2020-03-01" })), /^The view is on Other test, collection b, day 2020-03-01\./, "after the user picks b, a day alone applies to b");
  assert.deepEqual(await picksView.next(), { catalog: otherCatalog.url, collection: "b", datetime: "2020-03-01" }, "and the view gets b with the chat's day");
  assert.equal(((await call("open_view", { session: picks.session })).structuredContent as { state: State }).state.collection, "b", "a reopened view comes back on the user's pick");
  await call("report_selection", { session: picks.session, collection: "b", datetime: "2020-03-01", compare_datetime: "2019-03-01" });
  assert.match(text(await call("get_selection", { session: picks.session })), /The view is on day 2020-03-01, compared with day 2019-03-01\. The catalog cannot list this collection's items, so its dates are unknown\. Description: b data$/, "a compare day set in the view is part of the selection");
  await call("report_selection", { session: picks.session, collection: "b", datetime: "2020-05-01" });
  assert.deepEqual(unversioned(await poll(picks.session)), { catalog: otherCatalog.url, collection: "b", datetime: "2020-05-01", compare: { datetime: "2019-03-01" } }, "a new main day keeps the compare");
  assert.equal((await call("report_selection", { session: picks.session, collection: "b", compare_datetime: "2019-02-30" })).isError, true, "a compare day that is not a date is refused");
  await call("report_selection", { session: picks.session, collection: "b", datetime: "2020-05-01", compare_datetime: null });
  assert.match(text(await call("get_selection", { session: picks.session })), /The view is on day 2020-05-01\. The catalog cannot list this collection's items, so its dates are unknown\. Description: b data$/, "null ends the compare");
  await call("report_selection", { session: picks.session });
  assert.match(text(await call("show_collection", { session: picks.session, datetime: "2020-03-01" })), /No collection is shown/, "back to the list leaves no collection for a day alone");
  picksView.close();

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    String(input).startsWith("https://openveda.cloud/api/raster/cog/statistics?")
      ? Promise.resolve(Response.json({ b1: { percentile_2: 0, percentile_98: 1 } }))
      : realFetch(input, init);
  try {
    const fire = (await call("open_view", { catalog: "fires" })).structuredContent as { session: string };
    const fireView = follow(fire.session);
    const drawn = text(await call("show_collection", { session: fire.session, collection: "fire", datetime: "2021-09-10" }));
    assert.match(drawn, /^The view is on Fires test, collection fire, day 2021-08-15\. No data for 2021-09-10, so the map shows 2021-08-15\. Shows one file .+ Write one short sentence\.$/, "the reply names the day the map draws, with the preview notes");
    const state = await fireView.next();
    fireView.close();
    const beforeView = requests;
    const viewPreview = await call("preview_collection", { session: fire.session, id: "fire", datetime: state.datetime, bbox: state.bbox });
    assert.equal((viewPreview.structuredContent as { datetime: string }).datetime, "2021-08-15");
    assert.equal(requests, beforeView, "the view's preview of the same change reads no catalog again");
    await call("report_selection", { session: fire.session });
    const picked = await call("report_selection", { session: fire.session, collection: "fire" });
    assert.deepEqual(picked.structuredContent, { datetime: "2021-08-15" }, "the view learns the day it saved, so it does not take it for a day from the chat");
    assert.match(text(await call("get_selection", { session: fire.session })), /The view is on day 2021-08-15\./, "a pick in the view saves the day the map draws");
    const swipeView = follow(fire.session);
    const swiped = text(await call("show_collection", { session: fire.session, compare_datetime: "2021-09-20" }));
    assert.match(swiped, /^The view is on Fires test, collection fire, day 2021-08-15, swiped against day 2021-08-15\. .*Both days draw the same item.+ Write one short sentence\.$/, "a compare day names both days drawn and warns when they draw the same item");
    assert.equal(swiped.match(/Shows one file/g)?.length, 1, "a note both sides share is said once");
    assert.match(swiped, / Day 2021-08-15: No data for 2021-09-20, so the map shows 2021-08-15\. /, "a note of one side names its day");
    assert.deepEqual(await swipeView.next(), { catalog: fires.url, collection: "fire", datetime: "2021-08-15", compare: { datetime: "2021-09-20" } }, "the view gets the days asked for, it draws them itself");
    assert.match(text(await call("show_collection", { session: fire.session, compare_datetime: null })), /^The view is on Fires test, collection fire\. Write/, "null ends the compare");
    assert.deepEqual(await swipeView.next(), { catalog: fires.url, collection: "fire", datetime: "2021-08-15" }, "and the view gets one day again");
    swipeView.close();
  } finally {
    globalThis.fetch = realFetch;
  }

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
  await assert.rejects(fs.stat(path.join(dataDir, `.seen-${session}.txt`)), "and what their view saw");
} finally {
  await client.close();
  server.close();
}

console.log("ok: open_view starts a session on a catalog in a data folder that did not exist yet, a pick in the view stored in the session's view state and read, session's catalog searched, collection card described, show_collection and show_list written to the view state and seen by the open view, the session's catalog listed for the view, unknown and expired sessions refused and removed");
