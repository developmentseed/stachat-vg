// Catalog operators see this name in their logs and can tell the app's traffic apart.
const USER_AGENT = "stachat/0.0.0 (+https://github.com/vgeorge/stachat)";

// Statuses that mean "slow down" or "busy, try again", not "no such thing".
const RETRY_STATUS = new Set([429, 503, 504]);
const MAX_RETRIES = 2;
const MAX_WAIT_MS = 10_000;

// Retry-After is either seconds or an HTTP date. Without it, back off exponentially.
export function retryDelay(retryAfter: string | null, attempt: number, now = Date.now()): number {
  const seconds = Number(retryAfter);
  const fromHeader =
    retryAfter == null ? NaN : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
  const wait = Number.isFinite(fromHeader) && fromHeader >= 0 ? fromHeader : 1000 * 2 ** attempt;
  return Math.min(wait, MAX_WAIT_MS);
}

// Copernicus reportedly allows the strictest per-host rate found, and other catalogs publish none.
const MIN_GAP_MS = 200;
const nextStart = new Map<string, number>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Reserves the host's next free slot synchronously, so concurrent callers queue up.
function waitForSlot(url: string): Promise<unknown> {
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
    await waitForSlot(url);
    const res = await fetch(url, { ...init, headers });
    if (!RETRY_STATUS.has(res.status) || attempt === MAX_RETRIES) return res;
    await res.body?.cancel();
    await sleep(retryDelay(res.headers.get("retry-after"), attempt));
  }
}

// Like Promise.all over `items`, with at most `limit` calls running at once.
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
