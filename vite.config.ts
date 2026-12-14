import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  root: "view",
  plugins: [viteSingleFile()],
  build: { outDir: "../dist", emptyOutDir: true, rollupOptions: { input: "view/view.html" } },
});
