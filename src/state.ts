type Compare = { collection?: string; datetime: string };
export type ViewState = { catalog: string; collection?: string; datetime?: string; bbox?: number[]; compare?: Compare; version: number };
export type Change = { catalog?: string; collection?: string | null; datetime?: string; bbox?: number[]; compare?: Compare | null };

export function merge(state: ViewState, change: Change): ViewState {
  const version = state.version + 1;
  const catalog = change.catalog ?? state.catalog;
  if (catalog !== state.catalog || change.collection === null) return { catalog, version };
  const { collection = state.collection, datetime = state.datetime, bbox = state.bbox } = change;
  if (!collection) return { catalog, version };
  const compare = change.compare === undefined ? (collection === state.collection ? state.compare : undefined) : change.compare;
  return { catalog, collection, ...(datetime && { datetime }), ...(bbox && { bbox }), ...(compare && { compare }), version };
}
