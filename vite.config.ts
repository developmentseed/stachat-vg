import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  root: "view",
  plugins: [viteSingleFile()],
  build: { outDir: "../dist", emptyOutDir: true, cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"], rollupOptions: { input: "view/view.html" } },
});
