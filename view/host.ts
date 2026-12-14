import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const app = new App({ name: "stachat view", version: "0.0.0" });
export let session = "";
export const setSession = (id: string) => {
  session = id;
};
let reportsInOrder: Promise<CallToolResult | null> = Promise.resolve(null);

export const report = (collection?: string, datetime?: string) =>
  (reportsInOrder = reportsInOrder.then(() =>
    app.callServerTool({ name: "report_selection", arguments: { session, collection, datetime } }).catch(() => null),
  ));
export const reports = () => reportsInOrder;
