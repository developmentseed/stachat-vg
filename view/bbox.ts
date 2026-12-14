// A bbox with west past east crosses the antimeridian: https://github.com/radiantearth/stac-spec/blob/master/collection-spec/collection-spec.md#spatial-extent-object
export function cornersOf(bbox: number[] | null | undefined): [[number, number], [number, number]] | undefined {
  const [w, s, e, n] = bbox ?? [];
  const east = w > e ? e + 360 : e;
  const inRange = [w, e].every((x) => x >= -180 && x <= 180) && s >= -90 && n <= 90;
  if (bbox?.length !== 4 || !inRange || east === w || !(s < n)) return undefined;
  return [
    [s, w],
    [n, east],
  ];
}
