import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { cn as cnTables } from "cn/vite"
import { FontaineTransform } from "fontaine"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { defineConfig } from "vite"

import { pageFiles } from "./page-files"
import { pdfFiles } from "./pdf-files"
import { precompress } from "./precompress"
import { preloadFonts } from "./preload-fonts"

// The package ships web/dist with the runner, so the version of the build is
// the version that runs.
const { version } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"),
) as { version: string }

export default defineConfig({
  root: import.meta.dirname,
  define: { TILLER_VERSION: JSON.stringify(version) },
  plugins: [
    // Writes the merge tables of cn from the theme. All class groups stay,
    // so the tables change only with the theme, not with the sources.
    cnTables({ full: true, css: "src/index.css", out: "src/lib/cn-tables.ts" }),
    react(),
    tailwindcss(),
    // Adds a fallback face for each Geist font, sized from the font file to
    // the metrics of Arial (Liberation Sans on Linux), so text keeps its
    // place when the font arrives late. The face list of index.css names it.
    FontaineTransform.vite({
      fallbacks: {
        "Geist Variable": ["Arial", "Liberation Sans"],
        "Geist Mono Variable": ["Courier New", "Liberation Mono"],
      },
      fallbackName: (name) => `${name} Fallback`,
      // index.css names each font by its package path.
      resolvePath: (path) => createRequire(import.meta.filename).resolve(path),
    }),
    preloadFonts(),
    pdfFiles(),
    pageFiles(),
    precompress(),
  ],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src"),
      "@shared": resolve(import.meta.dirname, "../shared"),
    },
  },
  // One file for each worker. The policy of the diagram worker lets it load
  // no other script.
  worker: { format: "iife" },
  // Only a worker imports it, so the dev server finds it late, and then it
  // loads the whole page again.
  optimizeDeps: { include: ["mermaid"] },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Inline nothing: the CSP of the runner allows `data:` for images only.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        // The largest libraries of the first load. They change less often
        // than the app, so each group keeps its cache across a deploy, and
        // no chunk passes the 500 kB warning.
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 3,
            },
            {
              name: "base-ui",
              test: /node_modules[\\/]@base-ui[\\/]/,
              priority: 2,
            },
            {
              name: "tanstack",
              test: /node_modules[\\/]@tanstack[\\/]/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
})
