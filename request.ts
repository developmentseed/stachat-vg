const USER_AGENT = "stachat/0.0.0 (+https://github.com/vgeorge/stachat)";

const RETRY_STATUS = new Set([429, 503, 504]);
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 10_000;

// Retry-After is delay-seconds or an HTTP-date: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after
export function retryDelay(retryAfter: string | null, attempt: number, now = Date.now()): number {
  const seconds = Number(retryAfter);
  const fromHeader =
    retryAfter == null ? NaN : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
  const wait = Number.isFinite(fromHeader) && fromHeader >= 0 ? fromHeader : 1000 * 2 ** attempt;
  return Math.min(wait, MAX_WAIT_MS);
}

const MIN_GAP_MS = 200;
const nextStart = new Map<string, number>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function reserveSlot(url: string): Promise<unknown> {
  const host = new URL(url).host;
  const now = Date.now();
  const start = Math.max(now, nextStart.get(host) ?? 0);
  nextStart.set(host, start + MIN_GAP_MS);
  return sleep(start - now);
}

export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("user-agent", USER_AGENT);
  for (let attempt = 0; ; attempt++) {
    await reserveSlot(url);
    const res = await fetch(url, { ...init, headers });
    if (!RETRY_STATUS.has(res.status) || attempt === MAX_RETRIES) return res;
    await res.body?.cancel();
    const host = new URL(url).host;
    const retryAt = Date.now() + retryDelay(res.headers.get("retry-after"), attempt);
    nextStart.set(host, Math.max(nextStart.get(host) ?? 0, retryAt));
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
