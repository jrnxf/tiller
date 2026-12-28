// Checks the package as another app gets it. The package holds the four chat
// doors only, because the items of registry.json name its .tgz file as a
// dependency. The check packs it with `bun pm pack` (which runs prepack: the
// declarations), and installs the tarball in a folder of its own. There it
// checks the types of the chat doors and loads them. A file that the package
// leaves out, or a door that only resolves inside this repository, fails
// here. Then it builds the web app and reads the build.
//
// Run it with `bun run pack:check`. It needs the network for `bun install`,
// or a warm Bun cache.

import { $ } from "bun"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

import { FAKE_SOURCE_MARK } from "../web/src/api/fake-source/mark"

const root = resolve(import.meta.dir, "..")

/**
 * The wait for new releases in the bunfig.toml of the repo, in seconds. The
 * install lives outside the repo, so `bun add` there gets it as a flag: a version published minutes ago can still answer 404 for its tarball.
 */
const bunfig = Bun.TOML.parse(
  await Bun.file(join(root, "bunfig.toml")).text(),
) as { install?: { minimumReleaseAge?: unknown } }
const releaseAge = bunfig.install?.minimumReleaseAge
if (typeof releaseAge !== "number") {
  throw new Error("bunfig.toml sets no install.minimumReleaseAge")
}
const packageName = "@jrnxf/tiller"

function fail(message: string): never {
  throw new Error(`pack check: ${message}`)
}

async function exists(path: string): Promise<boolean> {
  return Bun.file(path).exists()
}

async function step(name: string, run: () => Promise<void>): Promise<void> {
  const started = performance.now()
  await run()
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(`ok   ${name} (${seconds} s)`)
}

// Each file under `dir` of the repository, by its path from the root.
async function inventory(dir: string): Promise<string[]> {
  return (
    await readdir(join(root, dir), { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
}

const work = await mkdtemp(join(tmpdir(), "tiller-pack-check-"))
try {
  const packDir = join(work, "pack")
  let tarball = ""

  await step("pack", async () => {
    await $`bun pm pack --destination ${packDir} --quiet`.cwd(root).quiet()
    const [name, ...more] = (await readdir(packDir)).filter((file) =>
      file.endsWith(".tgz"),
    )
    if (name === undefined || more.length > 0) {
      fail(`expected one tarball in ${packDir}`)
    }
    tarball = join(packDir, name)
  })

  // Another app, with the package as its one dependency.
  const app = join(work, "app")
  const installed = join(app, "node_modules", packageName)

  await step("install", async () => {
    await mkdir(app)
    await writeFile(join(app, "package.json"), "{}\n")
    await $`bun add ${tarball} --minimum-release-age=${releaseAge}`
      .cwd(app)
      .quiet()
  })

  // The registry gives the chat parts to another app, and they import these.
  await step("the chat doors check and load", async () => {
    await writeFile(
      join(app, "doors.ts"),
      `import { formatDuration } from "${packageName}/chat/client"
import { modelLabel } from "${packageName}/chat/client/providers"
import { PROTOCOL_VERSION } from "${packageName}/chat/protocol"
import { sniff } from "${packageName}/chat/server"

const version: number = PROTOCOL_VERSION
const words: string = formatDuration(version)
for (const door of [modelLabel, sniff]) {
  if (typeof door !== "function") throw new Error(words)
}
`,
    )
    await writeFile(
      join(app, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          module: "Preserve",
          moduleResolution: "bundler",
          types: [],
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        files: ["doors.ts"],
      }),
    )
    await $`bun ${join(root, "node_modules/typescript/bin/tsc")} -p .`
      .cwd(app)
      .quiet()
    await $`bun doors.ts`.cwd(app).quiet()
  })

  await step("files of the package", async () => {
    // The types of a door. With no such file, TypeScript reads the source, so
    // the step above still passes.
    const types = "dist/types/chat/protocol/index.d.ts"
    if (!(await exists(join(installed, types)))) {
      fail(`${types} is not in the installed package`)
    }
    // A fixture file is test data too: no screen imports it.
    const testFiles = (await readdir(installed, { recursive: true })).filter(
      (file) =>
        (file.endsWith(".test.ts") || file.endsWith(".fixtures.ts")) &&
        !file.split("/").includes("node_modules"),
    )
    if (testFiles.length > 0) {
      fail(`the package holds test files: ${testFiles.join(", ")}`)
    }
    // zod is a peer dependency: an app that takes the schemas of a chat door
    // must share one copy with them.
    if (await exists(join(installed, "node_modules", "zod", "package.json"))) {
      fail("the package installed its own copy of zod")
    }
  })

  await step("the web app leaves out the fake thread source", async () => {
    // The fake source runs in dev and test builds only (thread screens spec
    // 6.3, item 9). Its mark in a built file means a production import.
    await $`bun run build`.cwd(root).quiet()
    const built = await inventory("web/dist")
    if (!built.includes("web/dist/index.html")) {
      fail("the build made no web/dist/index.html")
    }
    for (const file of built) {
      if (
        (await Bun.file(join(root, file)).text()).includes(FAKE_SOURCE_MARK)
      ) {
        fail(`${file} holds the fake thread source`)
      }
    }
  })
} catch (error) {
  // A failed command of Bun Shell holds its output. Show it.
  if (error instanceof $.ShellError) {
    console.error(error.stdout.toString())
    console.error(error.stderr.toString())
  }
  throw error
} finally {
  await rm(work, { recursive: true, force: true })
}
