import { createHash } from "node:crypto"
import { readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, relative, resolve, sep } from "node:path"

import { isDiagramWorker } from "../desktop/contract"
import { PDF_FOLDER } from "./pdf-files"

import type { Plugin } from "vite"

/** The tag of the built page that names its build. `public/sw.js` reads it. */
const BUILD_META = "tiller-build"

/**
 * Files that the service worker never saves. `sw.js` holds the list itself.
 * The page frame of a note loads the page layer from an opaque origin, and a
 * service worker sees no request of such a frame.
 * The files that only a PDF needs stay out too: a PDF needs the machine. So
 * does the diagram worker: a page with no diagram never loads its 2.6 MB.
 */
const NOT_SAVED = new Set(["index.html", "sw.js", "page-layer.js"])

/** A script of `public/` that the page loads, so a build must not share it. */
const THEME = "theme.js"

const hashOf = (body: Uint8Array | string, form: "hex" | "base64") =>
  createHash("sha256").update(body).digest(form)

/** Replaces the one place of `from`. A page that has no such place is wrong. */
function replaceOnce(html: string, from: string, to: string): string {
  if (html.split(from).length !== 2) {
    throw new Error(`The built page must hold this one time: ${from}`)
  }
  return html.replace(from, () => to)
}

// Gives the service worker the list of the files of this build, with the hash
// of each one, so it saves one whole build or nothing (no server spec 5.5).
// The page names its build in a tag, because the runner changes the page, and
// then its hash is not known here.
//
// `theme.js` gets the hash of its content in its name, as each other script
// has. A page then never runs a script of another build: its names fit one
// build only.
export function pageFiles(): Plugin {
  let outDir = ""
  return {
    name: "tiller-page-files",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    // Before `closeBundle`, where precompress.ts reads the files.
    async writeBundle() {
      const theme = await readFile(join(outDir, THEME))
      const themeName = `assets/theme-${hashOf(theme, "hex").slice(0, 8)}.js`
      await writeFile(join(outDir, themeName), theme)
      await rm(join(outDir, THEME))
      const page = join(outDir, "index.html")
      const html = replaceOnce(
        await readFile(page, "utf8"),
        `src="/${THEME}"`,
        `src="/${themeName}"`,
      )

      const files: Record<string, string> = {}
      const entries = await readdir(outDir, {
        recursive: true,
        withFileTypes: true,
      })
      const names = entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(outDir, join(entry.parentPath, entry.name)))
        .map((name) => name.split(sep).join("/"))
        .filter((name) => !NOT_SAVED.has(name) && !name.startsWith(PDF_FOLDER))
      // Each server of the build knows this file by its name, and gives it a
      // policy with no network. Under another name, it would get the policy
      // of the page.
      if (names.filter(isDiagramWorker).length !== 1) {
        throw new Error("The build must hold one diagram worker.")
      }
      for (const name of names.toSorted()) {
        if (isDiagramWorker(name)) continue
        const body = await readFile(join(outDir, name))
        files[`/${name}`] = `sha256-${hashOf(body, "base64")}`
      }

      // The worker is a part of the build: two builds that differ only in it
      // must not share a cache.
      const worker = join(outDir, "sw.js")
      const code = await readFile(worker, "utf8")
      const id = hashOf(JSON.stringify([html, files, code]), "hex").slice(0, 16)
      const tag = `<meta name="${BUILD_META}" content="${id}" />`
      await writeFile(page, replaceOnce(html, "<head>", `<head>\n    ${tag}`))
      const list = JSON.stringify({ id, tag, files })
      await writeFile(worker, `self.tillerBuild = ${list}\n${code}`)
    },
  }
}
