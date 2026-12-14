import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

const dataDir = mkdtempSync(path.join(import.meta.dirname, ".check-"));
process.on("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.STACHAT_DATA_DIR = dataDir;
const { toDetail } = await import("../src/summaries.ts");

const base = "https://catalog.example/collections/no2";

assert.deepEqual(
  toDetail(
    {
      id: "no2",
      description: "Monthly [nitrogen dioxide](https://example.com/no2) columns\nfrom OMI.",
      license: "CC-BY-4.0",
      providers: [{ name: "NASA", roles: ["producer", "licensor"] }, { name: "Host", roles: ["host"] }],
      keywords: ["air quality", "NO2"],
      "dashboard:time_density": "month",
      summaries: { gsd: [1000] },
      "cube:variables": { no2: { description: "Nitrogen dioxide", unit: "mol/m2" } },
      item_assets: { cog_default: { title: "Default COG Layer" } },
      links: [
        { rel: "license", href: "/license.html" },
        { rel: "cite-as", href: "https://doi.org/10.1/x", title: "DOI" },
        { rel: "item", href: "https://example.com/items" },
      ],
    },
    base,
  ),
  {
    providers: [
      { name: "NASA", roles: ["producer", "licensor"] },
      { name: "Host", roles: ["host"] },
    ],
    license: "CC-BY-4.0",
    keywords: ["air quality", "NO2"],
    cadence: "month",
    resolution: "1000 m",
    measures: ["Nitrogen dioxide (mol/m2)"],
    description: "Monthly nitrogen dioxide columns from OMI.",
    links: [
      { label: "License", href: "https://catalog.example/license.html" },
      { label: "DOI", href: "https://doi.org/10.1/x" },
    ],
  },
  "a full record fills the card, relative links resolve, other link kinds are left out",
);

assert.deepEqual(
  toDetail({ id: "bare" }, base),
  { providers: [], license: null, keywords: [], cadence: null, resolution: null, measures: [], description: "", links: [] },
  "a sparse record gives an empty card",
);

assert.deepEqual(
  toDetail({ item_assets: { rgb: { title: "True color" }, thumb: { title: "Thumbnail" }, nir: {} } }, base).measures,
  ["True color", "nir"],
  "without variables, asset titles say what is measured",
);

const huge = "x".repeat(100_000);
const hostile = toDetail(
  {
    description: { nested: { deeper: [huge] } },
    license: ["MIT"],
    providers: [
      "NASA",
      { name: { first: "x" } },
      { name: `Line one\n\nLine two ${huge}`, roles: "producer" },
      ...Array.from({ length: 10 }, (_, i) => ({ name: `P${i}`, roles: [1, null, "host", huge, "a", "b", "c"] })),
    ],
    keywords: [42, null, { k: 1 }, ["nested"], "ok", ...Array.from({ length: 20 }, (_, i) => `k${i}`)],
    "dashboard:time_density": { every: "day" },
    gsd: "30",
    "cube:variables": [{ description: "array, not a map" }],
    links: [
      { rel: "about", href: "javascript:alert(1)" },
      { rel: "about", href: "JavaScript:alert(1)" },
      { rel: "license", href: "data:text/html,<script>alert(1)</script>" },
      { rel: "describedby", href: { url: "https://example.com" } },
      { rel: "constructor", href: "https://example.com/proto" },
      { rel: "__proto__", href: "https://example.com/proto" },
      { rel: ["about"], href: "https://example.com/array-rel" },
      "https://example.com/bare",
      null,
      ...Array.from({ length: 10 }, (_, i) => ({ rel: "about", href: `https://example.com/${i}`, title: `[About](javascript:x) ${huge}` })),
    ],
  },
  base,
);

assert.equal(hostile.description, "", "a nested object is not a description");
assert.equal(hostile.license, null, "a list is not a license");
assert.equal(hostile.cadence, null);
assert.equal(hostile.resolution, null, "a string is not a resolution");
assert.equal(hostile.providers.length, 5, "providers are capped");
assert.equal(hostile.providers[0].name, `Line one Line two ${huge}`.slice(0, 100), "names are flattened and capped");
assert.deepEqual(hostile.providers[0].roles, [], "a string is not a list of roles");
assert.deepEqual(hostile.providers[1].roles, ["host", "x".repeat(20), "a", "b"], "roles skip non-text, are capped in length and count");
assert.deepEqual(hostile.keywords, ["ok", ...Array.from({ length: 11 }, (_, i) => `k${i}`)], "keywords skip non-text and are capped");
assert.deepEqual(hostile.measures, [], "a list is not a map of variables");
assert.equal(hostile.links.length, 6, "links are capped");
assert.ok(
  hostile.links.every((l) => l.href.startsWith("https://example.com/") && /^\d$/.test(l.href.slice(-1))),
  "script, data, non-text and unknown-kind links never reach the card",
);
assert.equal(hostile.links[0].label, `About ${huge}`.slice(0, 60), "link labels lose markdown links and are capped");

console.log("ok: toDetail on a full, a sparse and a hostile collection record");
