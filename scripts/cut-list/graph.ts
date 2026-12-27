// The import graph of the repository, for the cut list (scripts/cut-list.ts).
// TypeScript parses each file and resolves each name with the tsconfig of its
// folder, so path aliases, package exports and `.d.ts` files resolve as they
// do in the typecheck.
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, extname, join, relative, resolve } from "node:path"
import ts from "typescript"

/**
 * How a file names another one:
 * - `import`: a static import or export, `import()`, `require()`.
 * - `type`: an import that TypeScript erases. A delete still breaks the types.
 * - `path`: a path that the code builds from its own place (a worker, a
 *   spawned script, a folder of data), or a path from the root of the
 *   repository in a string.
 * - `asset`: a script of an HTML page, or a file of the shadcn registry.
 */
export type EdgeKind = "import" | "type" | "path" | "asset"

export type Edge = {
  from: string
  to: string
  kind: EdgeKind
  /** The imported names. Empty for a whole module and for a path. */
  names: readonly string[]
}

/** A reference that names no file that the graph can find. */
export type Unseen = { from: string; line: number; text: string }

export type Graph = {
  files: readonly string[]
  edges: readonly Edge[]
  /**
   * The files that only export names of other files, such as
   * chat/client/index.ts. An import through one also has an edge to the file
   * that holds the name, so a walk does not need to go through it.
   */
  barrels: ReadonlySet<string>
  unseen: readonly Unseen[]
}

const CODE = /\.(ts|tsx|js|mjs)$/
/** The folders that hold product code. */
const SOURCE = /^(platform|web|chat|runner|desktop)(\/|$)/
const root = resolve(import.meta.dir, "../..")

/** The folders with a tsconfig of their own. The others use platform's. */
const PROJECTS = [
  "platform",
  "web",
  "chat",
  "runner",
  "e2e",
  "desktop",
  "evals",
]

/** Each file that git tracks or would track. */
export function repositoryFiles(cwd = root): string[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd },
  )
  if (listed.exitCode !== 0) throw new Error(listed.stderr.toString())
  return [...new Set(listed.stdout.toString().split("\0"))]
    .filter((file) => file !== "" && existsSync(join(cwd, file)))
    .toSorted()
}

export function buildGraph(cwd = root): Graph {
  const files = repositoryFiles(cwd)
  const known = new Set(files)
  const edges = new Map<string, Edge>()
  const unseen: Unseen[] = []
  const resolveName = resolver(cwd)
  const exported = new Map<string, Exports>()

  const add = (
    from: string,
    target: string,
    kind: EdgeKind,
    names: readonly string[] = [],
  ) => {
    const to = relative(cwd, target)
    if (!known.has(to) || to === from) return
    const key = `${from} ${to}`
    const old = edges.get(key)
    edges.set(key, {
      from,
      to,
      // One value import makes the whole edge a value import.
      kind: old === undefined || old.kind === "type" ? kind : old.kind,
      names: [...new Set([...(old?.names ?? []), ...names])].toSorted(),
    })
  }

  // A path to a folder reaches each file in it: the migrations, the sandbox
  // image, the agents of a test. A folder of product code is the target of an
  // alias or of a file watch, not of a load, so it reaches nothing. A folder
  // that holds the file itself is only a base for other paths.
  const addPath = (from: string, target: string) => {
    const to = relative(cwd, target)
    if (known.has(to)) return add(from, target, "path")
    if (to === "" || to.startsWith("..") || from.startsWith(`${to}/`)) return
    const inside = files.filter((file) => file.startsWith(`${to}/`))
    if (SOURCE.test(to) && inside.some((file) => CODE.test(file))) return
    for (const file of inside) add(from, join(cwd, file), "path")
  }

  for (const file of files) {
    const path = join(cwd, file)
    if (CODE.test(file)) {
      const source = ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      )
      exported.set(file, exportsOf(source))
      for (const found of moduleNames(source)) {
        if (found.name === null) {
          unseen.push({ from: file, line: found.line, text: found.text })
          continue
        }
        const target = resolveName(found.name, path)
        if (target !== null)
          add(file, target, found.type ? "type" : "import", found.names)
        else if (/^(\.|@\/|@platform\/)/.test(found.name))
          unseen.push({ from: file, line: found.line, text: found.name })
      }
      for (const target of builtPaths(source)) addPath(file, target)
      for (const text of rootPaths(source)) {
        if (known.has(text)) add(file, join(cwd, text), "path")
      }
    } else if (file.endsWith(".css")) {
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      for (const [, name] of css.matchAll(
        /(?:@(?:import|plugin|config|source)\s+|url\(\s*)["']?([^"')\s;]+)/g,
      )) {
        if (name?.startsWith(".")) addPath(file, resolve(dirname(path), name))
      }
    } else if (file === "registry.json") {
      // The shadcn registry hands these files to other projects.
      for (const [, name] of readFileSync(path, "utf8").matchAll(
        /"path":\s*"([^"]+)"/g,
      )) {
        if (name !== undefined) add(file, join(cwd, name), "asset")
      }
    } else if (file.endsWith(".html")) {
      // Vite serves `public/` and the folder of the page at `/`.
      for (const [, name] of readFileSync(path, "utf8").matchAll(
        /\b(?:src|href)="\/([^"#?]+)"/g,
      )) {
        if (name === undefined) continue
        add(file, join(dirname(path), name), "asset")
        add(file, join(dirname(path), "public", name), "asset")
      }
    }
  }

  // Follow each name through the barrels to the file that holds it.
  const barrels = new Set<string>()
  for (const [file, one] of exported) if (one.barrel) barrels.add(file)
  const holders = (barrel: string, name: string, seen: Set<string>): string[] =>
    seen.has(barrel)
      ? []
      : targetsOf(barrel).flatMap(({ to, stars, names }) => {
          const has = names.get(name)
          const inner = has ?? (stars ? name : undefined)
          if (inner === undefined) return []
          if (barrels.has(to))
            return holders(to, inner, new Set([...seen, barrel]))
          return has !== undefined || exported.get(to)?.names.has(inner)
            ? [to]
            : []
        })
  const targetsOf = (barrel: string) =>
    (exported.get(barrel)?.from ?? []).flatMap(
      ({ specifier, stars, names }) => {
        const target = resolveName(specifier, join(cwd, barrel))
        return target === null
          ? []
          : [{ to: relative(cwd, target), stars, names }]
      },
    )
  for (const { from, to, kind, names } of edges.values()) {
    if (!barrels.has(to) || barrels.has(from)) continue
    for (const name of names.length > 0 ? names : ["*"]) {
      const found = name === "*" ? [] : holders(to, name, new Set())
      // With no file for the name, each file behind the barrel counts, so
      // that a name which this reader does not find hides no import.
      for (const file of found.length > 0 ? found : behind(to, new Set()))
        add(from, join(cwd, file), kind, [name])
    }
  }
  return { files, edges: [...edges.values()], barrels, unseen }

  // Each file that a barrel exports from, through other barrels too.
  function behind(barrel: string, seen: Set<string>): string[] {
    if (seen.has(barrel)) return []
    seen.add(barrel)
    return targetsOf(barrel).flatMap(({ to }) =>
      barrels.has(to) ? behind(to, seen) : [to],
    )
  }
}

type Exports = {
  names: Set<string>
  barrel: boolean
  /** The exports that name another module. `names` maps outer to inner. */
  from: { specifier: string; stars: boolean; names: Map<string, string> }[]
}

function exportsOf(source: ts.SourceFile): Exports {
  const names = new Set<string>()
  const from: Exports["from"] = []
  let barrel = source.statements.length > 0
  for (const one of source.statements) {
    if (ts.isExportDeclaration(one)) {
      const inner = new Map<string, string>()
      const clause = one.exportClause
      if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const part of clause.elements) {
          names.add(part.name.text)
          inner.set(part.name.text, (part.propertyName ?? part.name).text)
        }
      }
      if (one.moduleSpecifier === undefined) barrel = false
      else if (ts.isStringLiteral(one.moduleSpecifier))
        from.push({
          specifier: one.moduleSpecifier.text,
          stars: clause === undefined,
          names: inner,
        })
      continue
    }
    barrel = false
    if (ts.isVariableStatement(one)) {
      for (const { name } of one.declarationList.declarations)
        if (ts.isIdentifier(name)) names.add(name.text)
    } else if (
      (ts.isFunctionDeclaration(one) ||
        ts.isClassDeclaration(one) ||
        ts.isTypeAliasDeclaration(one) ||
        ts.isInterfaceDeclaration(one) ||
        ts.isEnumDeclaration(one)) &&
      one.name !== undefined
    )
      names.add(one.name.text)
  }
  return { names, barrel, from }
}

/** Resolves a module name as the typecheck of the file does. */
function resolver(cwd: string) {
  const projects = new Map(
    PROJECTS.filter((name) => existsSync(join(cwd, name, "tsconfig.json"))).map(
      (name) => {
        const config = ts.getParsedCommandLineOfConfigFile(
          join(cwd, name, "tsconfig.json"),
          {},
          { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
        )
        if (config === undefined) throw new Error(`No tsconfig in ${name}`)
        const { options } = config
        const cache = ts.createModuleResolutionCache(cwd, (one) => one, options)
        return [name, { options, cache }] as const
      },
    ),
  )
  return (name: string, from: string): string | null => {
    const file = relative(cwd, from)
    // The pages of the browser tests are web code (e2e/tsconfig.json).
    const folder = /^e2e\/support\/.*-harness\.tsx$/.test(file)
      ? "web"
      : (file.split("/")[0] ?? "")
    const project = projects.get(folder) ?? projects.get("platform")
    if (project === undefined) return null
    const found = ts.resolveModuleName(
      name,
      from,
      project.options,
      ts.sys,
      project.cache,
    ).resolvedModule?.resolvedFileName
    if (found !== undefined) {
      const inside = !relative(cwd, found).startsWith("..")
      return inside && !found.includes("/node_modules/") ? found : null
    }
    // A stylesheet or a data file, which TypeScript does not resolve.
    const plain = resolve(dirname(from), name.replace(/\?.*$/, ""))
    return name.startsWith(".") && existsSync(plain) && statSync(plain).isFile()
      ? plain
      : null
  }
}

type ModuleName = {
  /** Null when the name is not a plain string. */
  name: string | null
  text: string
  line: number
  type: boolean
  names: string[]
}

function moduleNames(source: ts.SourceFile): ModuleName[] {
  const found: ModuleName[] = []
  const add = (
    node: ts.Expression | undefined,
    type: boolean,
    names: string[],
  ) => {
    if (node === undefined) return
    found.push({
      name: ts.isStringLiteralLike(node) ? node.text : null,
      text: node.getText(source),
      line:
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      type,
      names,
    })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const named = clause?.namedBindings
      const parts =
        named !== undefined && ts.isNamedImports(named) ? named.elements : []
      const names = parts.map((one) => (one.propertyName ?? one.name).text)
      if (clause?.name !== undefined) names.push("default")
      if (named !== undefined && ts.isNamespaceImport(named)) names.push("*")
      add(node.moduleSpecifier, isTypeClause(clause, parts), names)
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause
      const parts =
        clause !== undefined && ts.isNamedExports(clause) ? clause.elements : []
      const type =
        node.isTypeOnly ||
        (parts.length > 0 && parts.every((one) => one.isTypeOnly))
      const names = parts.map((one) => (one.propertyName ?? one.name).text)
      add(node.moduleSpecifier, type, names.length > 0 ? names : ["*"])
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument)) {
        const { literal } = node.argument
        if (ts.isStringLiteral(literal))
          add(literal, true, [node.qualifier?.getText(source) ?? "*"])
      }
    } else if (ts.isExternalModuleReference(node)) {
      add(node.expression, false, ["*"])
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === "require")
      )
        add(node.arguments[0], false, ["*"])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function isTypeClause(
  clause: ts.ImportClause | undefined,
  parts: readonly ts.ImportSpecifier[],
) {
  if (clause === undefined) return false
  if (clause.isTypeOnly) return true
  return (
    clause.name === undefined &&
    parts.length > 0 &&
    parts.every((one) => one.isTypeOnly)
  )
}

/**
 * The paths that a file builds from its own place: `join(import.meta.dir,
 * "x.ts")`, `new URL("./x", import.meta.url)`, and a const of the same file
 * that holds one of these.
 */
function builtPaths(source: ts.SourceFile): Set<string> {
  const consts = new Map<string, ts.Expression>()
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    )
      consts.set(node.name.text, node.initializer)
    ts.forEachChild(node, collect)
  }
  collect(source)

  // Null is a value that this reader does not know.
  const read = (node: ts.Expression, depth = 0): string | null => {
    if (depth > 8) return null
    const next = (one: ts.Expression) => read(one, depth + 1)
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isIdentifier(node)) {
      const value = consts.get(node.text)
      return value === undefined ? null : next(value)
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression)
    ) {
      if (["dir", "dirname"].includes(node.name.text))
        return dirname(source.fileName)
      return ["path", "filename", "url"].includes(node.name.text)
        ? source.fileName
        : null
    }
    if (ts.isNewExpression(node) && node.expression.getText() === "URL") {
      const [name, base] = node.arguments ?? []
      if (name === undefined || base === undefined) return null
      const [path, from] = [next(name), next(base)]
      return path === null || from === null || !from.startsWith("/")
        ? null
        : resolve(dirname(from), path)
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText()
      const parts = node.arguments.map(next)
      const [first] = parts
      if (callee === "fileURLToPath") return first ?? null
      if (/^(path\.)?dirname$/.test(callee))
        return first?.startsWith("/") ? dirname(first) : null
      if (!/^(path\.)?(join|resolve)$/.test(callee)) return null
      if (!first?.startsWith("/")) return null
      const known = parts.filter((part) => part !== null)
      // A part that is not known leaves the folder before it.
      const end = parts.indexOf(null)
      return resolve(...(end === -1 ? known : known.slice(0, end)))
    }
    return null
  }

  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const path = read(node)
      if (path?.startsWith("/") && path !== source.fileName) found.add(path)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** Strings that can be a path of a code file from the root. */
function rootPaths(source: ts.SourceFile): Set<string> {
  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) &&
      node.text.includes("/") &&
      extname(node.text) !== ""
    )
      found.add(node.text.replace(/^\.\//, ""))
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}
