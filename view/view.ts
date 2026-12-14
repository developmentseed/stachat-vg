import { app } from "./host.ts";
import { el } from "./panel.ts";
import { start, ViewData } from "./sync.ts";
import "./view.css";

app.ontoolresult = (result) => {
  const parsed = ViewData.safeParse(result.structuredContent);
  if (!parsed.success) {
    el("title").textContent = "The host did not pass a catalog to show.";
    return;
  }
  start(parsed.data);
};
app.onerror = console.error;
void app.connect();
