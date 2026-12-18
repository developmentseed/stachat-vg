import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const dataDir = mkdtempSync(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const { coverageFor, coverageIfRead, coverageOf, coverageText } = await import("../src/coverage.ts");
const { TRY_LATER } = await import("../src/preview.ts");

const months = ["2020-01-01", "2020-02-01", "2020-03-01", "2020-06-01", "2020-07-01", "2020-07-01"];
const monthly = coverageOf(months);
assert.deepEqual(
  monthly,
  {
    items: 6,
    dates: 5,
    first: "2020-01-01",
    last: "2020-07-01",
    cadence: "monthly",
    gaps: 1,
    longest: { after: "2020-03-01", before: "2020-06-01", days: 92 },
    perDay: { "2020-01-01": 1, "2020-02-01": 1, "2020-03-01": 1, "2020-06-01": 1, "2020-07-01": 2 },
    capped: false,
    stopped: false,
  },
  "the usual step names the cadence, a step well over it is a gap, two items on one day count once as a date",
);
assert.equal(
  coverageText(monthly!),
  "6 items on 5 dates from 2020-01-01 to 2020-07-01, monthly. 1 gap, the longest 92 days between 2020-03-01 and 2020-06-01.",
);
assert.equal(coverageText(coverageOf(["2021-12-31"])!), "1 item on one date, 2021-12-31.", "one item has no cadence");
assert.equal(coverageOf(["2020-01-01", "2020-01-09", "2020-01-17"])?.cadence, "every 8 days");
assert.match(coverageText(coverageOf(["2020-01-01", "2020-01-02"], { capped: true })!), /Only the first 2 items were read\.$/);
assert.match(coverageText(coverageOf(["2020-01-01"], { stopped: true })!), /The catalog stopped answering after 1 item, so later dates may be missing\.$/);
assert.equal(coverageOf([]), null, "no dated items give no coverage");

const day = (d: string) => ({ properties: { datetime: `${d}T12:00:00Z` } });
const asked: string[] = [];
const catalog = http.createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://x");
  asked.push(url.pathname + url.search);
  const json = (body: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const items = (id: string) => ({ id, links: [{ rel: "items", href: `/c/${id}/items` }] });
  if (["/c/paged", "/c/plain", "/c/broken", "/c/endless"].includes(url.pathname)) return json(items(url.pathname.slice(3)));
  if (url.pathname === "/c/broken/items") return url.searchParams.has("token") ? json({}, 500) : json({ features: [day("2020-01-01")], links: [{ rel: "next", href: "/c/broken/items?token=2" }] });
  if (url.pathname === "/c/endless/items") {
    const page = Number(url.searchParams.get("token") ?? 0);
    return json({ features: [day(`2020-01-${String((page % 28) + 1).padStart(2, "0")}`)], links: [{ rel: "next", href: `/c/endless/items?token=${page + 1}` }] });
  }
  if (url.pathname === "/c/static") return json({ id: "static", links: [{ rel: "item", href: "/i/one.json" }] });
  if (url.pathname === "/c/paged/items") {
    return url.searchParams.has("token")
      ? json({ features: [day("2020-01-02")] })
      : json({ features: [day("2020-01-01")], links: [{ rel: "next", href: "/c/paged/items?token=2" }] });
  }
  if (url.pathname === "/c/plain/items") return url.searchParams.has("fields") ? json({}, 400) : json({ features: [day("2019-05-05")] });
  json({}, 404);
});
await new Promise<void>((resolve) => catalog.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(catalog.address() as { port: number }).port}`;
const read = (id: string) => coverageFor(base, `${base}/c/${id}`);

try {
  assert.equal(coverageIfRead(base, `${base}/c/paged`), undefined, "nothing is known before a scan, and asking starts none");
  assert.ok(!asked.length, "asking what is known reads nothing from the catalog");
  const paged = await read("paged");
  assert.equal(coverageIfRead(base, `${base}/c/paged`), paged, "a finished scan is known without waiting");
  assert.ok(typeof paged !== "string");
  assert.deepEqual([paged.items, paged.first, paged.last, paged.cadence, paged.capped, paged.stopped], [2, "2020-01-01", "2020-01-02", "daily", false, false], "next links are followed");
  const first = new URL(asked.find((a) => a.startsWith("/c/paged/items")) ?? "", base);
  assert.equal(first.searchParams.get("limit"), "1000", "pages are asked large");
  assert.match(first.searchParams.get("fields") ?? "", /^id,properties\.datetime,/, "only ids and dates are asked for");

  const plain = await read("plain");
  assert.ok(typeof plain !== "string");
  assert.equal(plain.first, "2019-05-05", "an API that refuses fields is asked again without them");

  const broken = await read("broken");
  assert.ok(typeof broken !== "string");
  assert.deepEqual([broken.items, broken.capped, broken.stopped], [1, false, true], "a page that fails partway is a stopped scan, not a capped one");

  const endless = await read("endless");
  assert.ok(typeof endless !== "string");
  assert.deepEqual([endless.items, endless.capped, endless.stopped], [20, true, false], "a scan that reaches the page limit is capped, not stopped");

  assert.equal(await read("static"), "The catalog cannot list this collection's items, so its dates are unknown.");
  assert.equal(await read("gone"), TRY_LATER, "a missing collection says to try later");

  const before = asked.length;
  await read("paged");
  assert.equal(asked.length, before, "a second read comes from the cache");
} finally {
  catalog.close();
}
