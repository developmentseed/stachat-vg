export type ViewState = { catalog: string; collection?: string; datetime?: string; bbox?: number[]; version: number };
export type Change = { catalog?: string; collection?: string | null; datetime?: string; bbox?: number[] };

export function merge(state: ViewState, change: Change): ViewState {
  const version = state.version + 1;
  const catalog = change.catalog ?? state.catalog;
  if (catalog !== state.catalog || change.collection === null) return { catalog, version };
  const { collection = state.collection, datetime = state.datetime, bbox = state.bbox } = change;
  if (!collection) return { catalog, version };
  return { catalog, collection, ...(datetime && { datetime }), ...(bbox && { bbox }), version };
}
