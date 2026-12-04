import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import type { Express, Request, Response } from "express";
import { readSession, sessionExpired } from "./sessions.ts";

const MAX_EVENT_BYTES = 64_000;
const STREAMS_PER_SESSION = 10;
// A browser's EventSource reconnects after the server ends a stream, waiting as long as the last retry field says: https://html.spec.whatwg.org/multipage/server-sent-events.html#processing-model
const RECONNECT_IN_A_DAY = `retry: ${24 * 3_600_000}\n\n`;
// A view runs in a sandboxed frame on another origin, and Chrome asks a local server before a page reaches it: https://wicg.github.io/private-network-access/
const CROSS_ORIGIN = { "access-control-allow-origin": "*", "access-control-allow-private-network": "true" };

const streams = new Map<string, Set<Response>>();
let sharedPort: number | undefined;

setInterval(async () => {
  for (const [session, set] of streams) {
    const expired = await sessionExpired(session);
    if (expired) streams.delete(session);
    for (const res of set) {
      if (expired) res.end();
      else res.write(": ping\n\n");
    }
  }
}, 30_000).unref();

async function subscribe(req: Request, res: Response, maxStreams: number) {
  const { session } = req.query;
  if (typeof session !== "string" || !(await readSession(session))) return void res.status(404).end();
  if (res.closed) return;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...CROSS_ORIGIN });
  res.write(": open\n\n");
  const set = streams.get(session) ?? new Set();
  for (const oldest of set) {
    if (set.size < maxStreams) break;
    set.delete(oldest);
    oldest.end(RECONNECT_IN_A_DAY);
  }
  streams.set(session, set.add(res));
  res.on("close", () => {
    set.delete(res);
    if (!set.size && streams.get(session) === set) streams.delete(session);
  });
}

function deliver(session: string, data: unknown): number {
  const event = `data: ${JSON.stringify(data)}\n\n`;
  if (Buffer.byteLength(event) > MAX_EVENT_BYTES) throw new RangeError(`event over ${MAX_EVENT_BYTES} bytes`);
  const set = streams.get(session) ?? new Set();
  for (const res of set) res.write(event);
  return set.size;
}

async function receive(req: Request, res: Response) {
  // Browsers send Origin on every POST, so refusing it keeps web pages from pushing to views.
  if (req.headers.origin !== undefined) return void res.status(403).end();
  const { session, data } = (req.body ?? {}) as { session?: unknown; data?: unknown };
  if (typeof session !== "string" || !(await readSession(session))) return void res.status(404).end();
  if (data === undefined) return void res.status(400).end();
  try {
    res.json({ sent: deliver(session, data) });
  } catch {
    res.status(413).end();
  }
}

export function serveEvents(app: Express, maxStreams = STREAMS_PER_SESSION) {
  app.options("/events", (_req, res) => void res.set(CROSS_ORIGIN).status(204).end());
  app.get("/events", (req, res) => subscribe(req, res, maxStreams));
}

function hold(): Promise<void> {
  const app = createMcpExpressApp({ host: "127.0.0.1" });
  serveEvents(app);
  app.post("/publish", receive);
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "EADDRINUSE") console.error(`events port not bound: ${e.message}`);
      resolve();
    });
    server.listen(sharedPort, "127.0.0.1", () => {
      server.unref();
      resolve();
    });
  });
}

// Claude Desktop runs several copies of a stdio server. The first to bind the port holds the streams, the others publish through it.
export function shareEvents(port: number): Promise<void> {
  sharedPort = port;
  return hold();
}

async function send(session: string, data: unknown): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${sharedPort}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session, data }),
    signal: AbortSignal.timeout(2_000),
  }).catch(() => null);
  if (!res) {
    await hold();
    return 0;
  }
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 413) throw new RangeError(`event over ${MAX_EVENT_BYTES} bytes`);
    return 0;
  }
  return ((await res.json()) as { sent: number }).sent;
}

// A view opened by the previous tool call may still be connecting, so this waits a few seconds for one to listen.
export async function publish(session: string, data: unknown): Promise<number> {
  for (let tries = 0; tries < 8; tries++) {
    const sent = sharedPort === undefined ? deliver(session, data) : await send(session, data);
    if (sent) return sent;
    await sleep(750);
  }
  return 0;
}
