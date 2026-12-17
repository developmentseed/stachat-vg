import { z } from "zod";
import type { ViewState } from "../src/state.ts";
import { app, reports, session, setSession } from "./host.ts";
import { boundsOf, fit } from "./map.ts";
import { backToList, el, Listing, pick, pickedId, preview, showList, view, wanted } from "./panel.ts";

const State = z.object({
  catalog: z.string(),
  collection: z.string().optional(),
  datetime: z.string().optional(),
  bbox: z.array(z.number()).optional(),
  compare: z.object({ collection: z.string().optional(), datetime: z.string() }).optional(),
  version: z.number(),
});
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
true satisfies Same<z.infer<typeof State>, ViewState>;
export const ViewData = Listing.extend({ session: z.string(), state: State });

let follows = 0;
let applied = 0;
let wake = () => {};

async function apply(state: ViewState) {
  let shown = view;
  if (!shown) return;
  const switched = state.catalog !== shown.catalog.url;
  if (switched) {
    const result = await app.callServerTool({ name: "list_collections", arguments: { session } }).catch(() => null);
    if (view !== shown) return;
    const listing = Listing.safeParse(result?.structuredContent).data;
    if (listing?.catalog.url !== state.catalog) {
      el("picked").textContent = `The chat switched to ${state.catalog}, but its list did not load. This is still ${shown.catalog.title}.`;
      return;
    }
    shown = listing;
    showList(shown);
  }
  const open = el("detail").hidden ? "" : pickedId;
  const back = !!open && !state.collection;
  if (back) backToList();
  const chose = !!state.collection && state.collection !== open;
  const day = !!state.datetime && state.datetime !== wanted.datetime;
  const moved = !!state.bbox && String(state.bbox) !== String(wanted.bbox);
  const compared = state.compare?.datetime !== wanted.compare;
  wanted.datetime = state.datetime;
  wanted.bbox = state.bbox;
  wanted.compare = state.compare?.datetime;
  const c = shown.collections.find((x) => x.id === state.collection);
  const openCollection = shown.collections.find((x) => x.id === open);
  if (c && chose) void pick(c, true);
  else if (openCollection && !back && (day || moved || compared)) void preview(openCollection);
  const bounds = moved || chose ? boundsOf(state.bbox) : undefined;
  if (bounds) fit(bounds, 12);
  const changes = [
    switched && `switched to ${shown.catalog.title}`,
    back && "went back to the list",
    chose && `chose ${c?.title ?? `${state.collection}, which is not in this list`}`,
    day && `set the day to ${state.datetime}`,
    compared && !back && (state.compare ? `compared with ${state.compare.datetime}` : "ended the compare"),
    moved && bounds && "moved the map",
  ].filter(Boolean);
  if (changes.length) el("picked").textContent = `The chat ${changes.join(", ")}.`;
}

async function follow() {
  const current = ++follows;
  let reported = -1;
  while (current === follows) {
    if (!document.hidden) {
      const pending = reports();
      await pending;
      const seen = applied;
      const result = await app.callServerTool({ name: "poll_view", arguments: { session, ...(seen !== reported && { seen }) } }).catch(() => null);
      if (current !== follows) return;
      const polled = result?.isError ? undefined : State.safeParse(result?.structuredContent).data;
      el("following").hidden = !!polled;
      if (result?.isError) return;
      if (polled) reported = seen;
      if (reports() !== pending) continue;
      if (polled && polled.version > applied) {
        await apply(polled).catch(console.error);
        if (current !== follows) return;
        applied = polled.version;
        continue;
      }
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, 2_000);
    });
  }
}
document.addEventListener("visibilitychange", () => wake());

export function start(data: z.infer<typeof ViewData>) {
  setSession(data.session);
  applied = data.state.version;
  showList(data);
  void follow();
  void apply(data.state);
}
