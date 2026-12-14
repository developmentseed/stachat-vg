import assert from "node:assert/strict";
import { cornersOf } from "../view/bbox.ts";

assert.deepEqual(cornersOf([-10, 35, 30, 60]), [[35, -10], [60, 30]], "a normal bbox keeps its corners");
assert.deepEqual(cornersOf([170, -20, -170, 0]), [[-20, 170], [0, 190]], "a bbox across the antimeridian runs east past 180");
assert.deepEqual(cornersOf([-180, -90, 180, 90]), [[-90, -180], [90, 180]], "a global bbox stays in one world");
assert.equal(cornersOf([0, -100, 10, 0]), undefined, "a latitude past the pole is not drawn");
assert.equal(cornersOf([0, 10, 10, 0]), undefined, "south past north is not drawn");
assert.equal(cornersOf([190, 0, 10, 10]), undefined, "a longitude past 180 is not drawn");
assert.equal(cornersOf([5, 0, 5, 10]), undefined, "a bbox with no width is not drawn");
assert.equal(cornersOf([180, 0, -180, 10]), undefined, "a bbox with no width at the antimeridian is not drawn");
assert.equal(cornersOf([NaN, 0, 10, 10]), undefined, "a non-number is not drawn");
assert.equal(cornersOf([0, 0, 10]), undefined, "a short bbox is not drawn");
assert.equal(cornersOf([0, 0, 0, 10, 10, 100]), undefined, "a 3D bbox is not drawn");
assert.equal(cornersOf(null), undefined, "no bbox is not drawn");

console.log("ok: bbox corners for the map");
