import { readdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { brotliCompressSync, constants, gzipSync } from "node:zlib"

import type { Plugin } from "vite"

// Text files that compress well. Images and fonts are compressed already.
const compressible = /\.(m?js|css|html|svg|json|webmanifest|txt)$/

// A smaller file gains less than the encoding headers cost.
const MIN_BYTES = 1024

// Writes a .br and a .gz copy beside each text file of the build. The
// door sends the copy that the browser accepts (runner/server/door-page.ts).
// The build does the slow, best compression once, so a request costs no
// compression time.
export function precompress(): Plugin {
  let outDir = ""
  return {
    name: "tiller-precompress",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      for (const entry of await readdir(outDir, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile() || !compressible.test(entry.name)) continue
        const path = join(entry.parentPath, entry.name)
        const body = await readFile(path)
        if (body.byteLength < MIN_BYTES) continue
        await writeFile(
          `${path}.br`,
          brotliCompressSync(body, {
            params: {
              [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
              [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
            },
          }),
        )
        await writeFile(`${path}.gz`, gzipSync(body, { level: 9 }))
      }
    },
  }
}
