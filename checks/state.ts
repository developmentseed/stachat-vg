import assert from "node:assert/strict";
import { merge } from "../src/state.ts";

const start = { catalog: "a", version: 0 };
const shown = { catalog: "a", collection: "c1", datetime: "2020-03-01", bbox: [0, 0, 1, 1], version: 4 };

assert.deepEqual(merge(start, { collection: "c1" }), { catalog: "a", collection: "c1", version: 1 }, "a pick sets the collection and bumps the version");
assert.deepEqual(merge(start, { datetime: "2020-03-01" }), { catalog: "a", version: 1 }, "no collection, no day");
assert.deepEqual(merge(shown, { datetime: "2021-01-01" }), { ...shown, datetime: "2021-01-01", version: 5 }, "a day alone keeps the collection and area");
assert.deepEqual(merge(shown, { bbox: [2, 2, 3, 3] }), { ...shown, bbox: [2, 2, 3, 3], version: 5 }, "an area alone keeps the collection and day");
assert.deepEqual(merge(shown, { collection: "c2" }), { ...shown, collection: "c2", version: 5 }, "another collection keeps the day and area");
assert.deepEqual(merge(shown, { collection: null }), { catalog: "a", version: 5 }, "back to the list clears collection, day and area");
assert.deepEqual(merge(shown, { catalog: "a", collection: null }), { catalog: "a", version: 5 }, "listing the same catalog is back to the list");
assert.deepEqual(merge(shown, { catalog: "b", collection: null }), { catalog: "b", version: 5 }, "another catalog clears collection, day and area");
assert.deepEqual(merge(shown, { catalog: "b" }), { catalog: "b", version: 5 }, "even when the change names no list");
assert.deepEqual(merge(shown, { catalog: "a" }), { ...shown, version: 5 }, "reopening on the same catalog keeps everything");

const compare = { datetime: "2019-03-01" };
const comparing = { ...shown, compare };
assert.deepEqual(merge(shown, { compare }), { ...comparing, version: 5 }, "a compare day alone adds the right side to the collection shown");
assert.deepEqual(merge(start, { collection: "c1", compare }), { catalog: "a", collection: "c1", compare, version: 1 }, "a pick can start a compare");
assert.deepEqual(merge(start, { compare }), { catalog: "a", version: 1 }, "no collection, no compare");
assert.deepEqual(merge(comparing, { datetime: "2021-01-01" }), { ...comparing, datetime: "2021-01-01", version: 5 }, "a day alone keeps the compare");
assert.deepEqual(merge(comparing, { bbox: [2, 2, 3, 3] }), { ...comparing, bbox: [2, 2, 3, 3], version: 5 }, "an area alone keeps the compare");
assert.deepEqual(merge(comparing, { collection: "c1" }), { ...comparing, version: 5 }, "naming the same collection keeps the compare");
assert.deepEqual(merge(comparing, { collection: "c2" }), { ...shown, collection: "c2", version: 5 }, "another collection ends the compare");
assert.deepEqual(merge(comparing, { collection: "c2", compare }), { ...comparing, collection: "c2", version: 5 }, "unless the change starts one on it");
assert.deepEqual(merge(comparing, { compare: null }), { ...shown, version: 5 }, "null ends the compare");
assert.deepEqual(merge(comparing, { collection: null }), { catalog: "a", version: 5 }, "back to the list ends the compare");
assert.deepEqual(merge(comparing, { catalog: "b" }), { catalog: "b", version: 5 }, "a catalog switch ends the compare");

console.log("ok: a change merged into the view state keeps or clears the collection, day, area and compare day by the same rules the view follows");
