import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/",
  build: { target: "es2022", sourcemap: false },
  plugins: [react(), {
    name: 'label-pages',
    enforce: 'post',
    generateBundle(_, bundle) {
      const index = bundle['index.html'];
      for (const mode of ['audio', 'video']) {
        this.emitFile({ type: 'asset', fileName: `label/${mode}/index.html`, source: index.source });
      }
    },
  }],
});
