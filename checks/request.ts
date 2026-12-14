import assert from "node:assert/strict";
import http from "node:http";
import { MAX_HOSTS, hostCount, mapLimit, request, retryDelay } from "../src/request.ts";

const now = Date.parse("2026-11-27T12:00:00Z");
assert.equal(retryDelay("2", 0, now), 2000);
assert.equal(retryDelay(null, 0, now), 1000);
assert.equal(retryDelay(null, 1, now), 2000);
assert.equal(retryDelay("100", 0, now), 10_000, "capped");
assert.equal(retryDelay("Fri, 27 Nov 2026 12:00:03 GMT", 0, now), 3000);
assert.equal(retryDelay("garbage", 1, now), 2000, "unparseable falls back to backoff");
assert.equal(retryDelay(" ", 0, now), 1000, "blank falls back to backoff");

const agents = new Set<string>();
const hits: Record<string, number> = {};
const arrivals: { host: string; path: string; at: number }[] = [];
let inFlight = 0;
let peak = 0;

const server = http.createServer((req, res) => {
  const path = req.url ?? "";
  agents.add(req.headers["user-agent"] ?? "");
  arrivals.push({ host: req.headers.host ?? "", path, at: Date.now() });
  hits[path] = (hits[path] ?? 0) + 1;
  if (path === "/flaky" && hits[path] < 3) {
    res.writeHead(429, { "retry-after": "1" }).end();
    return;
  }
  if (path === "/gate" && hits[path] === 1) {
    res.writeHead(429, { "retry-after": "1" }).end();
    return;
  }
  if (path === "/hold") {
    res.writeHead(429, { "retry-after": "1" }).end();
    return;
  }
  if (path === "/busy") {
    res.writeHead(503).end();
    return;
  }
  const counted = req.headers.host?.startsWith("127.0.0.1") ?? false;
  if (counted) peak = Math.max(peak, ++inFlight);
  setTimeout(() => {
    if (counted) inFlight--;
    res.end(path);
  }, 1000);
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const { port } = server.address() as { port: number };
const base = `http://127.0.0.1:${port}`;

const sentAt: number[] = [];
const realFetch = globalThis.fetch;
let release!: () => void;
const gate = new Promise<void>((resolve) => (release = resolve));
globalThis.fetch = (input, init) => {
  if (String(input).startsWith(base)) sentAt.push(Date.now());
  if (String(input).endsWith(".slow.invalid/")) return gate.then(() => new Response());
  if (String(input).endsWith(".invalid/")) return Promise.resolve(new Response());
  return realFetch(input, init);
};

for (let i = 0; i < MAX_HOSTS; i++) await request(`http://host-${i}.invalid/`);
await request("http://host-0.invalid/");
const usedAgain = Date.now();
await request("http://one-more.invalid/");
assert.equal(hostCount(), MAX_HOSTS, "an idle host is dropped past the cap");
await request("http://host-0.invalid/");
assert.ok(Date.now() - usedAgain >= 150, `the oldest host, used again, is not the one dropped, its next call went ${Date.now() - usedAgain} ms later`);

const waiting = Array.from({ length: MAX_HOSTS }, (_, i) => request(`http://busy-${i}.slow.invalid/`));
await request("http://extra.invalid/");
assert.equal(hostCount(), MAX_HOSTS + 1, "no host with a call in flight is dropped, the cap gives way instead");
release();
await Promise.all(waiting);

const paths = Array.from({ length: 10 }, (_, i) => `/item-${i}`);
const begun = Date.now();
const [bodies, otherHostAt] = await Promise.all([
  mapLimit(paths, 4, async (p) => (await request(`${base}${p}`)).text()),
  request(`http://localhost:${port}/other`).then(() => arrivals.find((a) => a.host.startsWith("localhost"))?.at ?? Infinity),
]);
assert.deepEqual(bodies, paths, "results keep input order");
assert.ok(peak <= 4, `peak in flight was ${peak}`);
const cappedPeak = peak;
const gaps = sentAt.slice(1).map((t, i) => t - sentAt[i]);
assert.ok(Math.min(...gaps) >= 150, `smallest gap between sends was ${Math.min(...gaps)} ms`);
assert.ok(otherHostAt - begun < 150, `other host waited ${otherHostAt - begun} ms`);

let start = Date.now();
const flaky = await request(`${base}/flaky`);
assert.equal(flaky.status, 200);
assert.equal(hits["/flaky"], 3);
assert.ok(Date.now() - start >= 2000, "waited for Retry-After twice");

await Promise.all([request(`${base}/gate`), ...[1, 2, 3, 4].map((i) => request(`${base}/queued-${i}`))]);
const refusedAt = arrivals.find((a) => a.path === "/gate")!.at;
const queuedAfter = Math.min(...arrivals.filter((a) => a.path.startsWith("/queued")).map((a) => a.at - refusedAt));
assert.ok(queuedAfter >= 950, `requests already queued for the host waited out its hold, first one ${queuedAfter} ms after the refusal`);

start = Date.now();
const busy = await request(`${base}/busy`);
assert.equal(busy.status, 503);
assert.equal(hits["/busy"], 3);
assert.ok(Date.now() - start >= 3000, "backed off 1 s then 2 s");

const other = `http://localhost:${port}`;
start = Date.now();
const timedOut = await request(`${other}/hold`, { signal: AbortSignal.timeout(300) }).catch((e: unknown) => e);
const heldFor = Date.now() - start;
assert.ok(timedOut instanceof Error && timedOut.name === "TimeoutError", `held call ended with ${String(timedOut)}`);
assert.ok(heldFor < 900, `timeout ended the wait on a held host after ${heldFor} ms`);
assert.equal(hits["/hold"], 1, "the retry never reached the server");

for (let i = 0; i < MAX_HOSTS; i++) await request(`http://later-${i}.invalid/`);
const post = await request(`${other}/busy`, { method: "POST" });
assert.ok(Date.now() - start >= 950, `a host on hold kept its queue past the cap, its next call ended ${Date.now() - start} ms after the hold began`);
assert.equal(post.status, 503);
assert.equal(hits["/busy"], 4, "a refused POST is not resent");

assert.deepEqual([...agents], ["stachat/0.0.0 (+https://github.com/developmentseed/stachat-vg)"]);
console.log(`ok: peak ${cappedPeak} in flight through mapLimit, queued requests held, smallest gap ${Math.min(...gaps)} ms, other host not held, flaky answered on try 3, busy gave up after 3, held call timed out after ${heldFor} ms, POST sent once, agent ${[...agents][0]}`);
server.close();
