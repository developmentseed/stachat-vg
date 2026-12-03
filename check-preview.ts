import assert from "node:assert/strict";
import { contains, dayNote, nearestDay, overHttps, periodicDay, singleSlashes } from "./preview.ts";

const huge = "x".repeat(100_000);

const item = [-83.36, 34.16, -64.98, 48.61];
assert.equal(contains([-64.8, -83.5, 48.9, 34.1], item), false, "a bbox in the wrong axis order does not hold its item");
assert.equal(contains([-180, -90, 180, 90], item), true, "a global bbox holds any item");
assert.equal(contains([170, -20, -170, 0], [175, -10, -175, -5]), true, "a bbox across the antimeridian holds its item");
assert.equal(contains([170, -20, -170, 0], [0, -10, 10, -5]), false, "a bbox across the antimeridian does not hold the other side of the world");
assert.equal(contains([0, -20, 10, 0], [5, -10, 2, -5]), false, "a narrow bbox does not hold an item across the antimeridian");
assert.equal(contains([170, -20, -170, 0], [-175, -10, 175, -5]), false, "a bbox across the antimeridian does not hold an item spanning nearly the globe");
assert.equal(contains([170, -20, -170, 0], [172, -10, 178, -5]), true, "a bbox across the antimeridian holds an item west of the line");
assert.equal(contains([170, -20, -170, 0], [-178, -10, -172, -5]), true, "a bbox across the antimeridian holds an item east of the line");
assert.equal(contains([-180, -90, 180, 90], [175, -10, -175, -5]), true, "a global bbox holds an item across the antimeridian");
assert.equal(contains([-180, 10, 180, 0], [0, 2, 10, 8]), false, "a bbox with south past north is not plausible");
assert.equal(contains([NaN, -90, 180, 90], item), false, "a bbox with a non-number does not hold anything");
assert.equal(contains([-180, -90], item), false, "a short bbox does not hold anything");

assert.equal(singleSlashes("https://bucket.example//data//a.tif"), "https://bucket.example/data/a.tif");
assert.equal(singleSlashes("https://example.com/a/b.tif?x=1//2"), "https://example.com/a/b.tif?x=1//2", "the query is left alone");
assert.equal(singleSlashes("not a url"), "not a url", "an address that does not parse is left alone");
assert.equal(overHttps("s3://bucket/a/b.tif"), "https://bucket.s3.amazonaws.com/a/b.tif");
assert.equal(overHttps("https://example.com/a/b.tif"), "https://example.com/a/b.tif", "web addresses are left alone");
assert.equal(overHttps(`s3://${huge}`), `s3://${huge}`, "a bucket with no key is left alone");

const listed: [string, string] = ["2000-01-01", "2010-01-01"];
assert.equal(nearestDay(listed, "2007-06-01"), "2010-01-01", "a listed collection snaps to the closest date");
assert.equal(nearestDay(listed, "1990-01-01"), "2000-01-01");
assert.equal(nearestDay(listed, "not a day"), "2000-01-01", "an unreadable day falls back to the first listed date");

const span: [string, string] = ["2016-01-01", "2022-12-31"];
const month = (start: string, end: string) => ({ properties: { start_datetime: `${start}T00:00:00+00:00`, end_datetime: `${end}T00:00:00+00:00` } });
assert.equal(periodicDay("2021-01-15", month("2021-01-01", "2021-01-31"), span), "2021-01-15", "a covered day is drawn as asked");
assert.equal(periodicDay("2030-01-15", month("2023-09-01", "2023-09-30"), span), "2023-09-01", "past the last item draws that item's start");
assert.equal(periodicDay("2010-01-01", undefined, span), "2016-01-01", "with no item, before the start draws the first day");
assert.equal(periodicDay("2030-01-15", undefined, span), "2022-12-31", "with no item, past the end draws the last day");
assert.equal(periodicDay("2010-01-15", month("2010-01-01", "2010-01-31"), span), "2010-01-15", "an item before the declared start wins");
assert.equal(periodicDay("2023-09-15", month("2023-09-01", "2023-09-30"), span), "2023-09-15", "an item past the declared end wins");
assert.equal(periodicDay("1990-01-01", month("2023-09-01", "2023-09-30"), span), "2023-09-01", "an item that starts after the asked day draws its start");
assert.equal(dayNote("1990-01-01", "2023-09-01"), "No data for 1990-01-01, so the map shows 2023-09-01.");
assert.equal(periodicDay(undefined, month("2023-09-01", "2023-09-30"), span), "2023-09-01", "no day draws the newest item");
assert.equal(periodicDay(undefined, undefined, span), "2022-12-31", "no day and no item falls back to the end of the range");
assert.equal(periodicDay("2021-01-15", { properties: { datetime: "2021-01-01T00:00:00Z" } }, span), "2021-01-01", "an item with one date covers that day only");
assert.equal(
  periodicDay(undefined, { properties: { start_datetime: huge, end_datetime: 42, datetime: ["2021-01-01"] } }, span),
  "2022-12-31",
  "item dates that are not days are ignored",
);
assert.equal(periodicDay("2021-01-15", "an item", span), "2021-01-15", "an item that is not a record is ignored");

assert.equal(dayNote("2030-01-15", "2023-09-01"), "No data for 2030-01-15, so the map shows 2023-09-01.");
assert.equal(dayNote("2021-01-15", "2021-01-15"), null, "no note when the day is drawn as asked");
assert.equal(dayNote(undefined, "2023-09-01"), null, "no note when no day was asked");

console.log("ok: bbox test, address fixes, day snapping and its note");
