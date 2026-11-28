import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

let outDir;
export default defineConfig({
  base: "/",
  build: { target: "es2022", sourcemap: false },
  plugins: [react(), {
    // Labeling is dev-only: keep its review queue out of production output.
    name: 'drop-labeling',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    async closeBundle() { await rm(resolve(outDir, 'reviews'), { recursive: true, force: true }); },
  }],
});
