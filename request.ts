import PQueue from "p-queue";

const USER_AGENT = "stachat/0.0.0 (+https://github.com/vgeorge/stachat)";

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
  let queue = queues.get(host);
  if (queue) return queue;
  const idle = queues.size >= MAX_HOSTS && [...queues].find(([name, q]) => q.size + q.pending === 0 && !holds.has(name));
  if (idle) queues.delete(idle[0]);
  queues.set(host, (queue = new PQueue({ intervalCap: 1, interval: MIN_GAP_MS, strict: true })));
  return queue;
}

function hold(host: string, queue: PQueue, ms: number) {
  const until = Date.now() + ms;
  const current = holds.get(host);
  if (current && current.until >= until) return;
  clearTimeout(current?.timer);
  queue.pause();
  const timer = setTimeout(() => {
    holds.delete(host);
    queue.start();
  }, ms);
  holds.set(host, { until, timer });
}

export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const host = new URL(url).host;
  const queue = queueFor(host);
  const headers = new Headers(init.headers);
  headers.set("user-agent", USER_AGENT);
  const retries = ["GET", "HEAD"].includes(init.method?.toUpperCase() ?? "GET") ? MAX_RETRIES : 0;
  for (let attempt = 0; ; attempt++) {
    const res = await queue.add(() => fetch(url, { ...init, headers }), { signal: init.signal ?? undefined });
    if (!RETRY_STATUS.has(res.status)) return res;
    hold(host, queue, retryDelay(res.headers.get("retry-after"), attempt));
    if (attempt === retries) return res;
    await res.body?.cancel();
  }
}

export function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  return new PQueue({ concurrency: limit }).addAll(items.map((item) => () => fn(item)));
}
