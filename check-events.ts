import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const dataDir = await fs.mkdtemp(path.join(import.meta.dirname, ".check-"));
process.env.STACHAT_DATA_DIR = dataDir;
const { readSession, startSession } = await import("./sessions.ts");
const { publish, serveEvents, shareEvents } = await import("./events.ts");
const { createMcpExpressApp } = await import("@modelcontextprotocol/sdk/server/express.js");

const port = await new Promise<number>((resolve) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as net.AddressInfo;
    probe.close(() => resolve(port));
  });
});
const base = `http://127.0.0.1:${port}`;

const post = (body: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/publish`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }).then(async (res) => ({
    status: res.status,
    sent: res.ok ? ((await res.json()) as { sent: number }).sent : undefined,
  }));

async function listen(session: string, origin = base) {
  const stop = new AbortController();
  const res = await fetch(`${origin}/events?session=${session}`, { signal: stop.signal });
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("access-control-allow-origin"), "*", "a sandboxed view may read the stream");
  const reader = res.body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await next(), ": open\n\n");
  return { next, close: () => stop.abort() };
}

async function until(check: () => Promise<boolean>) {
  for (let tries = 0; tries < 50; tries++) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail("timed out");
}

const holder = spawn(process.execPath, ["main.ts", "--stdio"], {
  env: { ...process.env, EVENTS_PORT: String(port) },
  stdio: ["pipe", "ignore", "ignore"],
});

try {
  await until(() => fetch(`${base}/events`).then((res) => res.status === 404, () => false));
  await shareEvents(port);

  const session = await startSession("https://example.test/catalog.json");
  for (const unknown of ["", "../.catalogs", crypto.randomUUID()]) {
    assert.equal((await fetch(`${base}/events?session=${unknown}`)).status, 404, `no stream for session "${unknown}"`);
    assert.equal((await post(JSON.stringify({ session: unknown, data: 1 }))).status, 404, `no publish to session "${unknown}"`);
  }
  assert.equal((await post(JSON.stringify({ session, data: 1 }), { origin: "https://example.test" })).status, 403, "a web page cannot publish");
  assert.equal((await post(JSON.stringify({ session, data: "x".repeat(70_000) }))).status, 413, "an event is capped");
  assert.equal((await post(JSON.stringify({ session, data: "x".repeat(200_000) }))).status, 413, "a body is capped");
  await assert.rejects(publish(session, "x".repeat(70_000)), RangeError, "a large event fails at once, not as no listener");
  assert.equal((await post(JSON.stringify({ session, data: "é".repeat(40_000) }))).status, 413, "the event cap counts bytes");

  const view = await listen(session);
  assert.equal(await publish(session, { collection: "burn" }), 1, "another copy publishes through the holder");
  assert.equal(await view.next(), 'data: {"collection":"burn"}\n\n');
  view.close();
  await until(async () => (await post(JSON.stringify({ session, data: 1 }))).sent === 0);

  holder.kill();
  await new Promise((resolve) => holder.on("exit", resolve));
  assert.equal(await publish(session, { collection: "burn" }), 0, "says when no view listens");
  const again = await listen(session);
  assert.equal(await publish(session, { datetime: "2020-03-01" }), 1, "the copy that published took over the port");
  assert.equal(await again.next(), 'data: {"datetime":"2020-03-01"}\n\n');
  again.close();

  const catalog = "https://example.test/catalog.json";
  const [idle, recent] = [await startSession(catalog), await startSession(catalog)];
  for (const [i, s] of [session, idle, recent].entries()) {
    const before = new Date(Date.now() - (3 - i) * 60_000);
    await fs.utimes(path.join(dataDir, `.session-${s}.json`), before, before);
  }
  assert.ok(await readSession(session), "the oldest session is used again");
  const newest = await startSession(catalog, 3);
  assert.equal(await readSession(idle), null, "a start past the cap drops the least recently used session");
  assert.ok((await readSession(session)) && (await readSession(recent)) && (await readSession(newest)), "and keeps the others");

  const capped = createMcpExpressApp({ host: "127.0.0.1" });
  serveEvents(capped, 4);
  const cappedServer = capped.listen(0, "127.0.0.1");
  await new Promise((resolve) => cappedServer.on("listening", resolve));
  const cappedOrigin = `http://127.0.0.1:${(cappedServer.address() as net.AddressInfo).port}`;
  const views = [];
  for (let i = 0; i < 5; i++) views.push(await listen(newest, cappedOrigin));
  const [first, ...newer] = views;
  assert.equal(await first.next(), `retry: ${24 * 3_600_000}\n\n`, "a stream past the cap closes the oldest, which waits a day to reconnect");
  assert.equal(await first.next(), "", "and ends");
  assert.equal(await publish(newest, { collection: "burn" }), 4, "the newer streams stay open");
  for (const view of newer) assert.equal(await view.next(), 'data: {"collection":"burn"}\n\n');
  for (const view of newer) view.close();
  cappedServer.close();
} finally {
  holder.kill();
  await fs.rm(dataDir, { recursive: true });
}

console.log("ok: one copy holds the event streams, others publish through it and take over when it exits, unknown sessions, web pages and large events refused, closed streams dropped, least recently used session dropped past the cap, oldest stream closed past the cap per session");
