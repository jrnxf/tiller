// The bug this catches: the cut list says that a file only serves the agents
// in code, somebody deletes it, and a part that stays breaks, because it named
// the file in a way that the graph does not read.
import { afterAll, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { cutList } from "./cut-list"
import { buildGraph } from "./cut-list/graph"

const folder = realpathSync(mkdtempSync(join(tmpdir(), "cut-list-")))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const files: Record<string, string> = {
  "package.json": `{ "name": "app", "exports": { "./door": "./chat/door.ts" } }`,
  "platform/tsconfig.json": `{ "compilerOptions": { "module": "Preserve", "moduleResolution": "bundler" } }`,
  "web/tsconfig.json": `{ "compilerOptions": { "module": "Preserve", "moduleResolution": "bundler", "paths": { "@/*": ["./src/*"] } } }`,
  "platform/main.ts": `
    import { value } from "./old/static"
    import type { T } from "./old/type"
    export { again } from "./old/export"
    import { deep as renamed } from "./shared"
    import "app/door"
    const lazy = () => import("./old/dynamic")
    type Far = import("./old/import-type").Far
    const here = import.meta.dir
    new Worker(new URL("./old/worker.ts", import.meta.url))
    Bun.spawn(["bun", join(here, "old", "script.ts")])
    const data = join(import.meta.dir, "old/data")
  `,
  // A barrel. The import counts for the file that holds the name, and the
  // barrel itself breaks when a file that it exports from goes.
  "platform/shared/index.ts": `
    export * from "./inner"
    export { unused } from "../old/unused"
  `,
  "platform/shared/inner.ts": `export { deep } from "../old/deep"`,
  "platform/old/static.ts": `import "../both"; import "./only"`,
  "platform/old/type.ts": `export type T = 1`,
  "platform/old/export.ts": `export const again = 1`,
  "platform/old/deep.ts": `export const deep = 1`,
  "platform/old/unused.ts": `export const unused = 1`,
  "platform/old/dynamic.ts": `import "../only-old"`,
  "platform/old/import-type.ts": `export type Far = 1`,
  "platform/old/worker.ts": ``,
  "platform/old/script.ts": ``,
  "platform/old/data/0001.sql": ``,
  "platform/old/only.ts": ``,
  "platform/both.ts": ``,
  "platform/only-old.ts": ``,
  "chat/door.ts": `import "../platform/both"`,
  "web/index.html": `<script type="module" src="/src/main.tsx"></script>`,
  "web/src/main.tsx": `import { old } from "@/old/alias"; import "./index.css"`,
  "web/src/old/alias.ts": ``,
  "web/src/index.css": `@import "./old/theme.css";`,
  "web/src/old/theme.css": ``,
}

test("finds each way that a file that stays names a file that goes", () => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(folder, dirname(file)), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: folder }).exitCode).toBe(0)

  const list = cutList(buildGraph(folder), {
    stayRoots: ["platform/main.ts", "web/index.html"],
    goes: ["platform/old/", "web/src/old/"],
  })

  expect(list.couplings.map(({ from, to }) => `${from} -> ${to}`)).toEqual([
    "platform/main.ts -> platform/old/data/0001.sql",
    "platform/main.ts -> platform/old/deep.ts",
    "platform/main.ts -> platform/old/dynamic.ts",
    "platform/main.ts -> platform/old/export.ts",
    "platform/main.ts -> platform/old/import-type.ts",
    "platform/main.ts -> platform/old/script.ts",
    "platform/main.ts -> platform/old/static.ts",
    "platform/main.ts -> platform/old/type.ts",
    "platform/main.ts -> platform/old/worker.ts",
    "platform/shared/index.ts -> platform/old/unused.ts",
    "web/src/index.css -> web/src/old/theme.css",
    "web/src/main.tsx -> web/src/old/alias.ts",
  ])
  expect(list.products.get("chat/door.ts")).toBe("stays")
  expect(list.products.get("platform/both.ts")).toBe("both")
  expect(list.products.get("platform/only-old.ts")).toBe("goes")
})
