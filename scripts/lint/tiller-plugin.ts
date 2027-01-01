// The lint rules of this repository, as an oxlint JS plugin (.oxlintrc.json).

import { readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

type Node = {
  type: string
  name?: string
  value?: unknown
  object?: Node
  property?: Node
  callee?: Node
  source?: Node | null
  argument?: Node
  literal?: Node
  expression?: Node
  arguments?: Node[]
  parent?: Node
}

type Context = {
  filename: string
  report(report: { node: Node; message: string }): void
}

type Rule = {
  meta: { type: "problem" }
  create(context: Context): Record<string, (node: Node) => void>
}

// A failed Drizzle query throws an error whose message holds every parameter,
// and a route logs it. The run() of runner/store/run throws the driver error.
// The rule knows a query by `db.orm`, or by a Drizzle instance in a variable
// named `orm` or `tx`, in a method call. A plain call such as run() or
// inTransaction() is not checked. .oxlintrc.json turns it on for runner/.
const drizzleQuery =
  "CallExpression[callee.type='MemberExpression'] :matches(MemberExpression[property.name='orm'], MemberExpression[object.name=/^(orm|tx)$/])"

// The bun-sqlite driver runs a query at once, so nobody awaits it. The rule
// reports each call that runs a query (`.all()`, `.get()`, `.run()`,
// `.values()`) on a chain that starts at `orm` or `tx`, unless it sits in a
// function given to a `run(...)` call.
const RUNS_QUERY = /^(all|get|run|values)$/

function chainRoot(node: Node | undefined): Node | undefined {
  let at = node
  while (at) {
    if (at.type === "CallExpression") at = at.callee
    else if (at.type === "MemberExpression") at = at.object
    else return at
  }
  return undefined
}

function insideRun(node: Node): boolean {
  for (let at = node.parent; at; at = at.parent) {
    const fn =
      at.type === "ArrowFunctionExpression" || at.type === "FunctionExpression"
    const call = at.parent
    if (
      fn &&
      call?.type === "CallExpression" &&
      call.callee?.type === "Identifier" &&
      call.callee.name === "run"
    ) {
      return true
    }
  }
  return false
}

const drizzleRun: Rule = {
  meta: { type: "problem" },
  create(context) {
    const message =
      "Run a Drizzle query of the runner inside run() from runner/store/run."
    return {
      // An awaited builder runs its query too, outside run().
      [`AwaitExpression > ${drizzleQuery}`](node) {
        if (insideRun(node)) return
        context.report({ node, message })
      },
      "CallExpression[callee.type='MemberExpression']"(node) {
        const name = node.callee?.property?.name
        if (!name || !RUNS_QUERY.test(name)) return
        // `.values(rows)` of an insert builds the query. Only `.values()`
        // with no argument runs one.
        if (name === "values" && (node.arguments?.length ?? 0) > 0) return
        const root = chainRoot(node.callee)
        if (root?.type !== "Identifier" || !/^(orm|tx)$/.test(root.name ?? ""))
          return
        if (insideRun(node)) return
        context.report({ node, message })
      },
    }
  },
}

// The runner writes its queries with Drizzle (AGENTS.md). A `.query()` call on
// a database sends a SQL string, so the rule reports it. A query that Drizzle
// cannot write well keeps it, with a disable comment that says why. The GitHub
// GraphQL client also has a `query` method.
const noRawSql: Rule = {
  meta: { type: "problem" },
  create(context) {
    return {
      "CallExpression[callee.type='MemberExpression']:matches([callee.property.name='query'], [callee.property.value='query'])"(
        node,
      ) {
        if (node.callee?.object?.name === "graphql") return
        context.report({
          node,
          message:
            "Write this query with Drizzle in runner/store/. If Drizzle cannot write it, disable this rule on the line and say why.",
        })
      },
    }
  },
}

// The chat code (chat/) ships to other apps through the doors
// `@jrnxf/tiller/chat/*`, as TypeScript source. The wall has two sides:
// - A file under chat/ imports only other files under chat/ by a relative
//   path, the chat doors, and npm packages. A path out of chat/, a path alias
//   of this repository, or another door of the package would pull tiller code
//   or tiller config into each app.
// - A file outside chat/ imports chat code only through the doors, as the
//   other apps do. So tiller proves the doors before they ship.

// The public name of the chat doors. A rename of the package changes it here.
const CHAT_DOOR = "@jrnxf/tiller/chat/"
const PACKAGE = "@jrnxf/tiller"

function inside(dir: string, path: string): boolean {
  const rest = relative(dir, path)
  return rest !== ".." && !rest.startsWith(`..${sep}`)
}

// The root of the repository: the nearest folder above the file whose
// package.json names this package. Not the working folder, as an editor can
// run the linter from another one. Null when the file is not in the package.
const roots = new Map<string, string | null>()
function packageRoot(dir: string): string | null {
  const known = roots.get(dir)
  if (known !== undefined) return known
  let root: string | null = null
  try {
    const text = readFileSync(join(dir, "package.json"), "utf8")
    if ((JSON.parse(text) as { name?: unknown }).name === PACKAGE) root = dir
  } catch {
    // No package.json here, or one that does not parse.
  }
  if (root === null && dirname(dir) !== dir) root = packageRoot(dirname(dir))
  roots.set(dir, root)
  return root
}

// The file that a path or a path alias of the repository points to. Null for
// a package or a node: module.
function importTarget(specifier: string, file: string, root: string) {
  if (specifier.startsWith(".")) return resolve(dirname(file), specifier)
  // `@/` is web/src in the web app, and the root of the repository elsewhere.
  if (specifier.startsWith("@/")) {
    const web = resolve(root, "web")
    const base = inside(web, file) ? resolve(web, "src") : root
    return resolve(base, specifier.slice(2))
  }
  if (specifier.startsWith("@shared/")) {
    return resolve(root, "shared", specifier.slice("@shared/".length))
  }
  if (specifier.startsWith("/")) return specifier
  return null
}

function chatWallMessage(specifier: string, file: string) {
  const root = packageRoot(dirname(file))
  if (root === null) return null
  const chat = resolve(root, "chat")
  const target = importTarget(specifier, file, root)
  if (inside(chat, file)) {
    const out =
      (target !== null && !inside(chat, target)) ||
      // An alias works only with the tsconfig of this repository.
      specifier.startsWith("@/") ||
      specifier.startsWith("#") ||
      ((specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`)) &&
        !specifier.startsWith(CHAT_DOOR))
    return out
      ? `chat/ imports only chat/ by a relative path and npm packages, not "${specifier}". Pass what it needs in from the app.`
      : null
  }
  return target !== null && inside(chat, target)
    ? `Import chat code through its door (${CHAT_DOOR}...), not "${specifier}".`
    : null
}

// The registry items (registry.json at the root) ship parts of the web app
// to other apps as shadcn source. `shadcn add` copies the files of an item
// and rewrites only the `@/` paths, so a part of an item imports only what
// each host has:
// - react and react-dom, and the chat doors
// - the npm packages that its item lists in `dependencies`
// - `@/components/ui/<name>` for a ui item that its item lists in
//   `registryDependencies` (a name, or the URL of `<name>.json`)
// - `@/lib/utils`, which every shadcn app has
// - a file of its own item, or of an `@tiller/<item>` that its item lists
// Each .ts or .tsx file in a folder of the parts is in an item, so a new
// part cannot miss the registry.

type RegistryItem = {
  name: string
  dependencies?: string[]
  registryDependencies?: string[]
  files?: { path: string; type: string }[]
}

type Registry = {
  /** The item of each file, by its absolute path with no extension. */
  items: Map<string, RegistryItem>
  byName: Map<string, RegistryItem>
  /** The folders of the parts: each file in them is in an item. */
  folders: Set<string>
}

const ITEM_DOOR = "@tiller/"

// Keyed on the change time of registry.json, so a long-lived lint server
// sees an edit of the file.
const registries = new Map<string, { at: number; registry: Registry | null }>()
function registryAt(root: string): Registry | null {
  const path = join(root, "registry.json")
  let at = -1
  try {
    at = statSync(path).mtimeMs
  } catch {
    // No registry here.
  }
  const known = registries.get(root)
  if (known !== undefined && known.at === at) return known.registry
  const registry = at === -1 ? null : readRegistry(root, path)
  registries.set(root, { at, registry })
  return registry
}

// The whole registry, or null when it does not parse: shadcn build reports
// that. A half-read registry never goes in the cache.
function readRegistry(root: string, path: string): Registry | null {
  try {
    const { items } = JSON.parse(readFileSync(path, "utf8")) as {
      items: RegistryItem[]
    }
    const registry: Registry = {
      items: new Map(),
      byName: new Map(),
      folders: new Set(),
    }
    for (const item of items) {
      registry.byName.set(item.name, item)
      for (const file of item.files ?? []) {
        const at = resolve(root, file.path)
        registry.items.set(withoutExtension(at), item)
        if (file.type === "registry:component") {
          registry.folders.add(dirname(at))
        }
      }
    }
    return registry
  } catch {
    return null
  }
}

function withoutExtension(path: string): string {
  return path.replace(/\.(tsx?|jsx?)$/, "")
}

// The npm package of an import: `@scope/name` or `name`. A version in a
// dependency of registry.json (`name@1.2.3`) goes too.
function packageOf(specifier: string): string {
  const parts = specifier.split("/")
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? specifier)
  const at = name.indexOf("@", 1)
  return at === -1 ? name : name.slice(0, at)
}

function registryAllows(
  specifier: string,
  item: RegistryItem,
  registry: Registry,
  file: string,
  root: string,
): boolean {
  const pkg = packageOf(specifier)
  if (pkg === "react" || pkg === "react-dom") return true
  if (specifier === `${CHAT_DOOR}protocol`) return true
  if (specifier === `${CHAT_DOOR}client`) return true
  if (specifier === "@/lib/utils") return true
  const uses = item.registryDependencies ?? []
  if (specifier.startsWith("@/components/ui/")) {
    const name = specifier.slice("@/components/ui/".length)
    // A plain name, a namespaced one (`@shadcn/button`) or the URL of
    // `<name>.json`. An item of this registry (`@tiller/...`) is no ui item.
    return uses.some(
      (use) =>
        use === name ||
        (!use.startsWith(ITEM_DOOR) && use.endsWith(`/${name}`)) ||
        use.endsWith(`/${name}.json`),
    )
  }
  const target = importTarget(specifier, file, root)
  if (target === null) {
    return (
      !specifier.startsWith("node:") &&
      !specifier.startsWith("#") &&
      (item.dependencies ?? []).some((dep) => packageOf(dep) === pkg)
    )
  }
  const owner = registry.items.get(withoutExtension(target))
  return (
    owner !== undefined &&
    (owner === item || uses.includes(`${ITEM_DOOR}${owner.name}`))
  )
}

function registryMessage(specifier: string, file: string): string | null {
  const root = packageRoot(dirname(file))
  if (root === null) return null
  const registry = registryAt(root)
  const item = registry?.items.get(withoutExtension(file))
  if (registry == null || item === undefined) return null
  return registryAllows(specifier, item, registry, file, root)
    ? null
    : `The registry item "${item.name}" ships this file to other apps, and they do not have "${specifier}". Import react, a chat door, @/lib/utils, a ui item, an npm package or an item that registry.json lists for "${item.name}", or pass it in as a prop.`
}

// A part in a folder of the parts that no item lists.
function unlistedMessage(file: string): string | null {
  const root = packageRoot(dirname(file))
  if (root === null || /\.test\.tsx?$/.test(file)) return null
  const registry = registryAt(root)
  if (registry === null || !registry.folders.has(dirname(file))) return null
  return registry.items.has(withoutExtension(file))
    ? null
    : "This folder holds the parts of the registry items. List this file in an item of registry.json, or move it out of the folder."
}

// The module name of each form of import: a declaration, `import()`,
// `import("...").T` in a type, `import x = require("...")` and `require()`.
function moduleName(node: Node): unknown {
  switch (node.type) {
    case "TSImportType":
      return node.source?.value ?? node.argument?.literal?.value
    case "TSExternalModuleReference":
      return node.expression?.value
    case "CallExpression":
      return node.callee?.type === "Identifier" &&
        node.callee.name === "require"
        ? node.arguments?.[0]?.value
        : undefined
    default:
      return node.source?.value
  }
}

const chatWall: Rule = {
  meta: { type: "problem" },
  create(context) {
    const check = (node: Node) => {
      const specifier = moduleName(node)
      if (typeof specifier !== "string") return
      const message =
        chatWallMessage(specifier, context.filename) ??
        registryMessage(specifier, context.filename)
      if (message !== null) context.report({ node, message })
    }
    return {
      Program(node) {
        const message = unlistedMessage(context.filename)
        if (message !== null) context.report({ node, message })
      },
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      TSExternalModuleReference: check,
      CallExpression: check,
    }
  },
}

// The desktop shell (desktop/) is a package of its own (decision 0012), and
// its main process runs with Node and Electron. The wall has two sides:
// - A file under desktop/ imports only other files under desktop/ by a
//   relative path, npm packages (Electron among them), `node:` modules, the
//   chat doors and the launch agent door (LAUNCHD_DOOR), whose functions the
//   main process calls to install and drive the runner (desktop shell spec
//   5.6). A path out of desktop/, a path alias of this repository, or another
//   door of the package would pull runner code into the app.
// - A file outside desktop/ imports only desktop/contract.ts, the type of the
//   preload object, and never `electron`. So the web UI stays a web page
//   that also runs in a browser.
// desktop/contract.ts imports nothing, so the web UI pulls in no shell code
// through it.
// The workspace name of the package (DESKTOP_PACKAGE) reaches desktop/ too,
// so it maps to desktop/ before the checks. Inside desktop/ it is refused
// as well: a file there uses a relative path.

const DESKTOP_PACKAGE = "@jrnxf/tiller-desktop"
const LAUNCHD_DOOR = "@jrnxf/tiller/runner/launchd"

function desktopTarget(specifier: string, file: string, root: string) {
  if (specifier === DESKTOP_PACKAGE) return resolve(root, "desktop")
  if (specifier.startsWith(`${DESKTOP_PACKAGE}/`)) {
    return resolve(root, "desktop", specifier.slice(DESKTOP_PACKAGE.length + 1))
  }
  return importTarget(specifier, file, root)
}

function desktopWallMessage(specifier: string, file: string): string | null {
  const root = packageRoot(dirname(file))
  if (root === null) return null
  const desktop = resolve(root, "desktop")
  const contract = resolve(desktop, "contract")
  const target = desktopTarget(specifier, file, root)
  if (inside(desktop, file)) {
    if (withoutExtension(file) === contract) {
      return "desktop/contract.ts imports nothing: the web UI imports it."
    }
    const out =
      (target !== null && !inside(desktop, target)) ||
      packageOf(specifier) === DESKTOP_PACKAGE ||
      // An alias works only with the tsconfig of this repository.
      specifier.startsWith("@/") ||
      specifier.startsWith("#") ||
      ((specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`)) &&
        !specifier.startsWith(CHAT_DOOR) &&
        specifier !== LAUNCHD_DOOR)
    return out
      ? `desktop/ imports only desktop/ by a relative path, npm packages, node: modules, the chat doors and ${LAUNCHD_DOOR}, not "${specifier}".`
      : null
  }
  if (packageOf(specifier) === "electron") {
    return "Import electron only in desktop/. The web UI reaches the shell through the preload object (desktop/contract.ts)."
  }
  return target !== null &&
    inside(desktop, target) &&
    withoutExtension(target) !== contract
    ? `Outside desktop/, import only desktop/contract, not "${specifier}".`
    : null
}

const desktopWall: Rule = {
  meta: { type: "problem" },
  create(context) {
    const check = (node: Node) => {
      const specifier = moduleName(node)
      if (typeof specifier !== "string") return
      const message = desktopWallMessage(specifier, context.filename)
      if (message !== null) context.report({ node, message })
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      TSExternalModuleReference: check,
      CallExpression: check,
    }
  },
}

// The phone app (phone/) is a package of its own too, with its own React. A
// file in it imports only phone/ by a relative path, npm packages, the chat
// doors and shared/. No file outside phone/ imports from it.
const PHONE_PACKAGE = "@jrnxf/tiller-phone"

function phoneWallMessage(specifier: string, file: string): string | null {
  const root = packageRoot(dirname(file))
  if (root === null) return null
  const phone = resolve(root, "phone")
  const target = importTarget(specifier, file, root)
  const own = packageOf(specifier) === PHONE_PACKAGE
  if (!inside(phone, file)) {
    return own || (target !== null && inside(phone, target))
      ? `Only phone/ imports from phone/, not "${specifier}". Move the code to shared/.`
      : null
  }
  const shared = specifier.startsWith("@shared/")
  const out =
    own ||
    (target !== null && !shared && !inside(phone, target)) ||
    specifier.startsWith("@/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:") ||
    ((specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`)) &&
      !specifier.startsWith(CHAT_DOOR))
  return out
    ? `phone/ imports only phone/ by a relative path, npm packages, the chat doors and @shared/, not "${specifier}".`
    : null
}

const phoneWall: Rule = {
  meta: { type: "problem" },
  create(context) {
    const check = (node: Node) => {
      const specifier = moduleName(node)
      if (typeof specifier !== "string") return
      const message = phoneWallMessage(specifier, context.filename)
      if (message !== null) context.report({ node, message })
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
      TSExternalModuleReference: check,
      CallExpression: check,
    }
  },
}

export default {
  meta: { name: "tiller" },
  rules: {
    "chat-wall": chatWall,
    "desktop-wall": desktopWall,
    "drizzle-run": drizzleRun,
    "no-raw-sql": noRawSql,
    "phone-wall": phoneWall,
  },
}
