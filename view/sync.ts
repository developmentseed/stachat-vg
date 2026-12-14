import { z } from "zod";
import { app, session, setSession } from "./host.ts";
import { boundsOf, fit } from "./map.ts";
import { backToList, el, Listing, pick, pickedId, preview, showList, view, wanted } from "./panel.ts";

export const ViewData = Listing.extend({ session: z.string(), collection: z.string().optional(), version: z.number() });
const Update = z.object({
  catalog: Listing.shape.catalog,
  collection: z.string().optional(),
  chose: z.boolean().optional(),
  datetime: z.string().optional(),
  bbox: z.array(z.number()).optional(),
});
type Update = z.infer<typeof Update>;
const Polled = z.object({ updates: z.array(z.object({ version: z.number(), update: z.unknown() })) });

let follows = 0;
let applied = 0;
let wake = () => {};

async function apply({ catalog, collection, chose, datetime, bbox }: Update) {
  let shown = view;
  if (!shown) return;
  const switched = catalog.url !== shown.catalog.url;
  if (switched) {
    const result = await app.callServerTool({ name: "list_collections", arguments: { session } }).catch(() => null);
    if (view !== shown) return;
    const listing = Listing.safeParse(result?.structuredContent).data;
    if (listing?.catalog.url !== catalog.url) {
      el("picked").textContent = `The chat switched to ${catalog.title}, but its list did not load. This is still ${shown.catalog.title}.`;
      return;
    }
    shown = listing;
    showList(shown);
  }
  const back = !switched && !collection && !el("detail").hidden;
  if (back) backToList();
  if (datetime) wanted.datetime = datetime;
  if (bbox) wanted.bbox = bbox;
  const c = shown.collections.find((x) => x.id === collection);
  const open = el("detail").hidden ? undefined : shown.collections.find((x) => x.id === pickedId);
  if (c && chose) void pick(c, true);
  else if (open && (datetime || bbox)) void preview(open);
  const bounds = boundsOf(bbox);
  if (bounds) fit(bounds);
  const changes = [
    switched && `switched to ${catalog.title}`,
    back && "went back to the list",
    chose && `chose ${c?.title ?? `${collection}, which is not in this list`}`,
    datetime && `set the day to ${datetime}`,
    bounds && "moved the map",
  ].filter(Boolean);
  if (changes.length) el("picked").textContent = `The chat ${changes.join(", ")}.`;
}

async function follow() {
  const current = ++follows;
  let reported = -1;
  while (current === follows) {
    if (!document.hidden) {
      const seen = applied;
      const result = await app.callServerTool({ name: "poll_view", arguments: { session, ...(seen !== reported && { seen }) } }).catch(() => null);
      if (current !== follows) return;
      const polled = result?.isError ? undefined : Polled.safeParse(result?.structuredContent).data;
      el("following").hidden = !!polled;
      if (result?.isError) return;
      if (polled) reported = seen;
      const fresh = polled?.updates.filter(({ version }) => version > applied) ?? [];
      for (const { version, update } of fresh) {
        const parsed = Update.safeParse(update);
        if (parsed.success) await apply(parsed.data).catch(console.error);
        else console.error(parsed.error);
        if (current !== follows) return;
        applied = version;
      }
      if (fresh.length) continue;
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
  applied = data.version;
  showList(data);
  void follow();
  if (data.collection) void apply({ catalog: data.catalog, collection: data.collection, chose: true });
}
