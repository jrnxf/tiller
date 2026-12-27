// Gives the agents the packages of this install. An agents folder, such as
// ~/.config/tiller/agents, has no node_modules, so `@jrnxf/tiller/define` and
// `zod` in an agent resolve to nothing there. An import of this module maps
// each of those names to the file that the app itself loads, for the whole
// process. So the app and the agents share one copy. React is in the map too:
// the app renders the mail of an agent, and a hook works only when the
// component and the renderer use the same React.
//
// Import it before the first agent. `tiller test` gives it to `bun test` as a
// preload.
//
// Bun 1.4.5 calls no `onResolve` of a runtime plugin for a plain import, such
// as `import { z } from "zod"`. `build.module` works, and it takes exact names
// only. A name loads its file at its first import.

import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"

type PackageExports = Record<string, string | { types?: string }>

/** One import that the install gives, with its source file and its types. */
export type AgentImport = Readonly<{ file: string; types: string }>

const install = createRequire(import.meta.url)

// Both come from the place of this file, never from the working folder. The
// app does not export its package.json, so that one comes by its path.
const packages = {
  "@jrnxf/tiller": resolve(import.meta.dir, "../package.json"),
  zod: Bun.resolveSync("zod/package.json", import.meta.dir),
}

function importsOf(name: string, manifest: string): [string, AgentImport][] {
  const { exports } = install(manifest) as { exports: PackageExports }
  return Object.entries(exports).flatMap(([path, target]) => {
    // `./package.json` and the pattern `./v4/locales/*` are no module names.
    if (typeof target === "string" || target.types === undefined) return []
    if (path.includes("*")) return []
    const specifier = join(name, path)
    return [
      [
        specifier,
        {
          file: Bun.resolveSync(specifier, import.meta.dir),
          types: join(dirname(manifest), target.types),
        },
      ],
    ]
  })
}

/** Each import that the install gives to an agent, by its name. */
export const agentImports: ReadonlyMap<string, AgentImport> = new Map(
  Object.entries(packages).flatMap(([name, manifest]) =>
    importsOf(name, manifest),
  ),
)

/** The names of React that a mail component and its packages import. */
const reactImports = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react/compiler-runtime",
  "react-dom",
  "react-dom/server",
]

Bun.plugin({
  name: "agent-imports",
  setup(build) {
    for (const [specifier, { file }] of agentImports) {
      // Not async, and a copy of the exports: a package of the app that calls
      // `require("zod")` gets an error or a part of the module otherwise.
      build.module(specifier, () => ({
        loader: "object",
        exports: { ...install(file) },
      }))
    }
    for (const specifier of reactImports) {
      const file = Bun.resolveSync(specifier, import.meta.dir)
      // React is CommonJS, so `import React from "react"` needs a default.
      build.module(specifier, () => {
        const react = install(file) as Record<string, unknown>
        return { loader: "object", exports: { ...react, default: react } }
      })
    }
  },
})
