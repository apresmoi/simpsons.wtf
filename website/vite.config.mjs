import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { compactReview, mergeReviews } from "./src/review/pairs.mjs";

const LABELS = resolve(import.meta.dirname, "labels/reviews.json");
let outDir;

// Dev-only: the labeler mirrors every label into labels/reviews.json, which is committed and shipped.
const labelStore = {
  name: "label-store",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use("/__labels", async (req, res) => {
      try {
        const saved = JSON.parse(await readFile(LABELS, "utf8"));
        let merged = saved;
        if (req.method === "POST") {
          let body = "";
          for await (const chunk of req) body += chunk;
          merged = mergeReviews(saved, JSON.parse(body));
          if (merged.length !== saved.length) {
            await writeFile(LABELS, `[\n${merged.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
            // The file is not watched (no reload mid-review), so drop the cached module: the next page load gets every label.
            for (const mod of server.moduleGraph.getModulesByFile(LABELS) || []) server.moduleGraph.invalidateModule(mod);
          }
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(merged));
      } catch (error) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: error.message }));
      }
    });
  },
};

export default defineConfig({
  base: "/",
  build: { target: "es2022", sourcemap: false },
  // Writing labels must not reload the page mid-review.
  server: { watch: { ignored: [LABELS] } },
  plugins: [react(), labelStore, {
    // Ship only the label fields the editor reads.
    name: "compact-labels",
    apply: "build",
    enforce: "pre",
    async load(id) {
      if (id.split("?")[0] !== LABELS) return;
      const reviews = mergeReviews(JSON.parse(await readFile(LABELS, "utf8"))).map(compactReview);
      return JSON.stringify(reviews); // still JSON: Vite's JSON plugin turns it into a module
    },
  }, {
    // Labeling is dev-only: keep its review queue out of production output.
    name: 'drop-labeling',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    async closeBundle() { await rm(resolve(outDir, 'reviews'), { recursive: true, force: true }); },
  }],
});
