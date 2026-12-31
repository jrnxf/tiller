import { readdir, readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"

import type { Plugin } from "vite"

const packageFile = createRequire(import.meta.filename).resolve(
  "pdfjs-dist/package.json",
)
const root = dirname(packageFile)

/**
 * What pdf.js asks for by name while it reads a PDF: its worker, the decoders
 * of the two image types of a scan, and the character maps of Chinese,
 * Japanese and Korean text. The policy of the page runs no WebAssembly, so
 * only the decoders in plain JavaScript go.
 */
async function pdfNames(): Promise<Map<string, string>> {
  const maps = (await readdir(join(root, "cmaps"))).filter((name) =>
    name.endsWith(".bcmap"),
  )
  return new Map(
    [
      "legacy/build/pdf.worker.min.mjs",
      "wasm/jbig2_nowasm_fallback.js",
      "wasm/openjpeg_nowasm_fallback.js",
      ...maps.map((name) => `cmaps/${name}`),
    ].map((name) => [basename(name), join(root, name)]),
  )
}

/** The folder of these files in the build. The service worker skips it. */
export const PDF_FOLDER = "assets/pdfjs-"

/**
 * Serves those files under their own names, which pdf.js needs. The version
 * in the folder is what makes a name fit one build only.
 */
export function pdfFiles(): Plugin {
  let folder = ""
  return {
    name: "tiller-pdf-files",
    async config() {
      const { version } = JSON.parse(await readFile(packageFile, "utf8")) as {
        version: string
      }
      folder = `${PDF_FOLDER}${version}/`
      return { define: { PDF_FILES: JSON.stringify(`/${folder}`) } }
    },
    async configureServer(server) {
      const names = await pdfNames()
      server.middlewares.use(`/${folder}`, (request, response, next) => {
        const path = names.get((request.url ?? "").replace(/^\//, ""))
        if (path === undefined) return next()
        void readFile(path).then((body) => {
          if (/\.m?js$/.test(path)) {
            response.setHeader("content-type", "text/javascript")
          }
          response.end(body)
        }, next)
      })
    },
    async generateBundle() {
      for (const [name, path] of await pdfNames()) {
        this.emitFile({
          type: "asset",
          fileName: folder + name,
          source: await readFile(path),
        })
      }
    },
  }
}
