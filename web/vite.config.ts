import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { cn as cnTables } from "cn/vite"
import { FontaineTransform } from "fontaine"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { defineConfig, type ProxyOptions } from "vite"

import { pageFiles } from "./page-files"
import { precompress } from "./precompress"
import { preloadFonts } from "./preload-fonts"

// `bun run dev` sends `/v1` to a throwaway runner (scripts/dev.ts). TILLER_API
// points the page at a hub in place of it. The hub takes only its own Host, and
// a write only with its own Origin, so the proxy sends both as those of the hub.
const remote = process.env.TILLER_API
const hub: ProxyOptions | null = remote
  ? {
      target: remote,
      changeOrigin: true,
      configure: (proxy) => {
        const origin = new URL(remote).origin
        proxy.on("proxyReq", (request) => {
          if (request.getHeader("origin") !== undefined) {
            request.setHeader("origin", origin)
          }
        })
      },
    }
  : null

// The package ships web/dist with the service, so the version of the build is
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
    pageFiles(),
    precompress(),
  ],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src"),
      // Only for types, which the build erases. The alias keeps a value
      // import from this path working too.
      "@platform": resolve(import.meta.dirname, "../platform"),
      "@shared": resolve(import.meta.dirname, "../shared"),
    },
  },
  server: {
    // `/dev/sign-in` of the fake hub sets the session cookie for the host of
    // this dev server (platform/testing/fake-service.ts).
    proxy: hub === null ? undefined : { "/api": hub, "/v1": hub, "/dev": hub },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Inline nothing: the CSP of the service allows `data:` for images only.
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
