import PQueue from "p-queue";

const USER_AGENT = "stachat/0.0.0 (+https://github.com/developmentseed/stachat-vg)";

export const RETRY_STATUS = new Set([429, 503, 504]);
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 10_000;
const MIN_GAP_MS = 200;

// Retry-After is delay-seconds or an HTTP-date: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after
export function retryDelay(retryAfter: string | null, attempt: number, now = Date.now()): number {
  const seconds = Number(retryAfter);
  const fromHeader =
    !retryAfter?.trim() ? NaN : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
  const wait = Number.isFinite(fromHeader) && fromHeader >= 0 ? fromHeader : 1000 * 2 ** attempt;
  return Math.min(wait, MAX_WAIT_MS);
}

export const MAX_HOSTS = 500;
const queues = new Map<string, PQueue>();
const holds = new Map<string, { until: number; timer: NodeJS.Timeout }>();

export const hostCount = () => queues.size;

function queueFor(host: string): PQueue {
  const known = queues.get(host);
  if (!known && queues.size >= MAX_HOSTS) {
    for (const [name, q] of queues) {
      if (q.size + q.pending > 0 || holds.has(name)) continue;
      queues.delete(name);
      break;
    }
  }
  const queue = known ?? new PQueue({ intervalCap: 1, interval: MIN_GAP_MS, strict: true });
  queues.delete(host);
  queues.set(host, queue);
  return queue;
}

function hold(host: string, ms: number) {
  const until = Date.now() + ms;
  const current = holds.get(host);
  if (current && current.until >= until) return;
  clearTimeout(current?.timer);
  const queue = queueFor(host);
  queue.pause();
  const timer = setTimeout(() => {
    holds.delete(host);
    queue.start();
  }, ms);
  holds.set(host, { until, timer });
}

export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const host = new URL(url).host;
  const headers = new Headers(init.headers);
  headers.set("user-agent", USER_AGENT);
  const retries = ["GET", "HEAD"].includes(init.method?.toUpperCase() ?? "GET") ? MAX_RETRIES : 0;
  for (let attempt = 0; ; attempt++) {
    const res = await queueFor(host).add(() => fetch(url, { ...init, headers }), { signal: init.signal ?? undefined });
    if (!RETRY_STATUS.has(res.status)) return res;
    hold(host, retryDelay(res.headers.get("retry-after"), attempt));
    if (attempt === retries) return res;
    await res.body?.cancel();
  }
}

export function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  return new PQueue({ concurrency: limit }).addAll(items.map((item) => () => fn(item)));
}

type Held<T> = { until: number; reply: Promise<T>; done?: T };

export function cached<A extends unknown[], T>(read: (...args: A) => Promise<T>, ttlOf: (done: T) => number, max: number) {
  const held = new Map<string, Held<T>>();
  const get = (...args: A): Promise<T> => {
    const key = JSON.stringify(args);
    const entry = held.get(key);
    if (entry && Date.now() < entry.until) return entry.reply;
    held.delete(key);
    if (held.size >= max) held.delete(held.keys().next().value ?? "");
    const reply = read(...args);
    held.set(key, { until: Infinity, reply });
    reply.then(
      (done) => held.get(key)?.reply === reply && held.set(key, { until: Date.now() + ttlOf(done), reply, done }),
      () => held.get(key)?.reply === reply && held.delete(key),
    );
    return reply;
  };
  const peek = (...args: A): T | undefined => {
    const entry = held.get(JSON.stringify(args));
    return entry && Date.now() < entry.until ? entry.done : undefined;
  };
  return { get, peek };
}
