// The cut list of the agents in code (docs/specs/remove-agents-in-code/spec.md,
// section 5, task 1). It lists, for each file, which product imports it. It
// changes no file but its own list of known couplings, with `--write`.
//
//   bun scripts/cut-list.ts              the lines of each folder, by product
//   bun scripts/cut-list.ts --files      each file: its product, its importers
//   bun scripts/cut-list.ts <file>...    who imports a file, and what for
//   bun scripts/cut-list.ts --couplings  what stays and imports what goes
//   bun scripts/cut-list.ts --check      fails on a coupling that is not known
//   bun scripts/cut-list.ts --write      writes the known couplings again
//
// The products:
//   stays    only what stays reaches the file
//   goes     only the agents in code reach it, so a delete is safe
//   both     each product reaches it, so it stays
//   neither  no entry of a product reaches it: a tool, a fake, or a part that
//            nothing uses yet. A person must look.
//
// What it cannot see, because no file names the other one:
// - The URL of a route in the web app or the CLI (`/api/usage`), and the
//   route in the service.
// - A table in SQL or in platform/db/schema.ts, which holds all of them.
// - A name that the code builds from data: the files of `agents/`, which the
//   registry loads, and the paths in the text of a script. `--files` ends
//   with each import that has no plain name.
// - The page that a browser test of e2e/ opens. Each one shows as `neither`.
// - The parts of one file. A file with a branch for each product shows as a
//   file that stays with couplings.
// - A command in package.json, in CI or in the docs.
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"

import { buildGraph, type Edge, type Graph } from "./cut-list/graph"
import { GOES, STAY_ROOTS } from "./cut-list/products"

export type Product = "stays" | "goes" | "both" | "neither"

const root = resolve(import.meta.dir, "..")
const KNOWN = "scripts/cut-list/couplings.txt"

const named = (file: string, name: string) =>
  name.endsWith("/") ? file.startsWith(name) : file === name

function groupBy<K, V>(all: Iterable<V>, keyOfOne: (one: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>()
  for (const one of all) {
    const key = keyOfOne(one)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [one])
    else group.push(one)
  }
  return groups
}

const isTest = (file: string) => TEST.test(file)
// A browser test opens a page by its URL, so its imports do not tell which
// product it tests.
const BROWSER_TEST = /^e2e\/.*\.spec\.ts$/

const TEST =
  /\.(test|live|sandbox|spec|fixtures)\.tsx?$|^(tests|e2e|evals|scripts)\/|^platform\/(testing\/|runtime\/runner-contract\.ts)|^desktop\/(test|e2e|scripts)\//

type Lists = { stayRoots: readonly string[]; goes: readonly string[] }

export type CutList = {
  graph: Graph
  /** The product of each file that is not a test. */
  products: ReadonlyMap<string, Product>
  /** The product that each test, and each tool of `scripts/`, needs. */
  tests: ReadonlyMap<string, Product>
  /** The files that stay and import a file of the agents in code. */
  couplings: readonly Edge[]
  /** The names of products.ts that match no file. */
  gone: readonly string[]
}

export function cutList(
  graph: Graph,
  { stayRoots, goes }: Lists = { stayRoots: STAY_ROOTS, goes: GOES },
): CutList {
  const isDeclared = (file: string) => goes.some((name) => named(file, name))
  const ends = (file: string) => isDeclared(file) && !isTest(file)

  const edgesOf = groupBy(graph.edges, (edge) => edge.from)
  // A product does not go through a test or a tool: scripts/fake-service.ts
  // (`tiller dev`) imports the whole service.
  const walk = (from: readonly string[], stop: (file: string) => boolean) => {
    const seen = new Set(from)
    // The loop also visits the files that it adds.
    for (const file of seen) {
      if (graph.barrels.has(file)) continue
      for (const { to } of edgesOf.get(file) ?? []) if (!stop(to)) seen.add(to)
    }
    return seen
  }
  const stay = walk(stayRoots, (file) => ends(file) || isTest(file))
  const cut = walk(graph.files.filter(ends), isTest)

  const products = new Map<string, Product>()
  for (const file of graph.files) {
    if (isTest(file)) continue
    const [stays, leaves] = [stay.has(file), cut.has(file)]
    products.set(
      file,
      stays ? (leaves ? "both" : "stays") : leaves ? "goes" : "neither",
    )
  }

  const tests = new Map<string, Product>()
  for (const file of graph.files) {
    if (!isTest(file)) continue
    if (BROWSER_TEST.test(file)) {
      tests.set(file, "neither")
      continue
    }
    const used = new Set<Product>()
    // A test reaches the product through its helpers too.
    for (const one of walk([file], (to) => !isTest(to))) {
      for (const { to } of edgesOf.get(one) ?? []) {
        const product = products.get(to)
        if (product !== undefined) used.add(product)
      }
    }
    const subject = products.get(file.replace(/\.test(?=\.tsx?$)/, ""))
    const stays = used.has("stays") || subject === "both"
    tests.set(
      file,
      used.has("goes")
        ? stays
          ? "both"
          : "goes"
        : used.size > 0
          ? "stays"
          : "neither",
    )
  }

  return {
    graph,
    products,
    tests,
    couplings: graph.edges
      .filter(
        ({ from, to }) => stay.has(from) && ends(to) && !graph.barrels.has(to),
      )
      .toSorted((a, b) => keyOf(a).localeCompare(keyOf(b), "en")),
    gone: [...stayRoots, ...goes].filter(
      (name) => !graph.files.some((file) => named(file, name)),
    ),
  }
}

const keyOf = ({ from, to }: Edge) => `${from} -> ${to}`
const ORDER: readonly Product[] = ["stays", "both", "goes", "neither"]
const CODE = /\.(ts|tsx|js|css|sh|sql)$/

function linesOf(file: string): number {
  return readFileSync(join(root, file), "utf8").split("\n").length - 1
}

function known(): Set<string> {
  const text = readFileSync(join(root, KNOWN), "utf8")
  return new Set(
    text.split("\n").filter((line) => line !== "" && !line.startsWith("#")),
  )
}

function check(list: CutList): number {
  const allowed = known()
  const found = list.couplings.filter((edge) => !allowed.has(keyOf(edge)))
  for (const edge of found) {
    console.log(
      `${keyOf(edge)} (${edge.names.join(", ") || edge.kind})\n` +
        "  The first file stays and the second one goes with the agents in code (docs/specs/remove-agents-in-code/spec.md).",
    )
  }
  if (found.length > 0) {
    console.log(
      `\nMove the shared part to a file that stays. If the coupling is right for now, run \`bun scripts/cut-list.ts --write\`.`,
    )
  }
  for (const name of list.gone) {
    console.log(`${name} is in scripts/cut-list/products.ts, but no file is.`)
  }
  return found.length + list.gone.length > 0 ? 1 : 0
}

function write(list: CutList) {
  const head = [
    "# The files that stay and import a file of the agents in code, as",
    "# `bun scripts/cut-list.ts --write` found them. The removal ends with",
    "# none (docs/specs/remove-agents-in-code/spec.md).",
  ]
  const lines = [...head, ...list.couplings.map(keyOf), ""]
  writeFileSync(join(root, KNOWN), lines.join("\n"))
  console.log(`${list.couplings.length} couplings in ${KNOWN}`)
}

function printCouplings(list: CutList) {
  const byFile = groupBy(list.couplings, (edge) => edge.from)
  for (const [from, edges] of byFile) {
    console.log(`${from} (${edges.length})`)
    for (const { to, kind, names } of edges)
      console.log(`  ${to} [${kind}] ${names.join(", ")}`)
  }
  console.log(`${list.couplings.length} couplings in ${byFile.size} files`)
}

/** The number of files of each product that import a file. */
function importersOf(list: CutList, file: string): Map<Product, Edge[]> {
  const edges = list.graph.edges.filter(
    (edge) => edge.to === file && list.products.has(edge.from),
  )
  return groupBy(edges, (edge) => list.products.get(edge.from) ?? "neither")
}

function printFiles(list: CutList) {
  const count = new Map<string, Map<Product, number>>()
  for (const { from, to } of list.graph.edges) {
    const product = list.products.get(from)
    if (product === undefined) continue
    const one = count.get(to) ?? new Map<Product, number>()
    count.set(to, one.set(product, (one.get(product) ?? 0) + 1))
  }
  for (const [title, products] of [
    ["product", list.products],
    ["test", list.tests],
  ] as const) {
    for (const [file, product] of products) {
      if (!CODE.test(file)) continue
      const by = count.get(file)
      const importers = ORDER.flatMap((one) =>
        by?.has(one) ? [`${one} ${by.get(one)}`] : [],
      )
      console.log(
        [title, product, file, linesOf(file), importers.join(", ")].join("\t"),
      )
    }
  }
  for (const { from, line, text } of list.graph.unseen)
    console.log(["unseen", "", `${from}:${line}`, "", text].join("\t"))
}

function printOne(list: CutList, file: string) {
  const product = list.products.get(file) ?? list.tests.get(file)
  if (product === undefined) {
    console.log(`${file}: no such file`)
    process.exitCode = 1
    return
  }
  console.log(`${file}: ${product}`)
  for (const [one, edges] of importersOf(list, file)) {
    console.log(`  imported by ${edges.length} (${one})`)
    for (const { from, kind, names } of edges)
      console.log(`    ${from} [${kind}] ${names.join(", ")}`)
  }
}

function printSummary(list: CutList) {
  const rows = new Map<string, Record<Product, number>>()
  for (const [file, product] of list.products) {
    if (!/\.(ts|tsx)$/.test(file)) continue
    const [top = "", next = ""] = file.split("/")
    const folder =
      top !== "platform"
        ? top
        : next.includes(".")
          ? "platform/*.ts"
          : `platform/${next}`
    for (const name of new Set([folder, top])) {
      const row = rows.get(name) ?? { stays: 0, both: 0, goes: 0, neither: 0 }
      row[product] += linesOf(file)
      rows.set(name, row)
    }
  }
  console.log("Lines of TypeScript without tests:")
  console.table(Object.fromEntries([...rows].toSorted()), [...ORDER])
  const tests = groupBy(list.tests, ([, product]) => product)
  console.log(
    `Tests and tools: ${ORDER.map((one) => `${tests.get(one)?.length ?? 0} ${one}`).join(", ")}`,
  )
  const holders = new Set(list.couplings.map((edge) => edge.from)).size
  console.log(`Couplings: ${list.couplings.length} in ${holders} files`)
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      check: { type: "boolean" },
      couplings: { type: "boolean" },
      files: { type: "boolean" },
      write: { type: "boolean" },
    },
  })
  const list = cutList(buildGraph())
  if (values.write) write(list)
  if (values.couplings) printCouplings(list)
  if (values.files) printFiles(list)
  for (const file of positionals) printOne(list, file)
  if (values.check) process.exitCode = check(list)
  else if (positionals.length === 0 && Object.keys(values).length === 0)
    printSummary(list)
}
