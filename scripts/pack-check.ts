// Checks the package as an installer gets it. It packs the app with
// `bun pm pack` (which runs prepack: the declarations and the console build),
// installs the tarball in a folder of its own, and runs the type check, the
// tests and `tiller check` of a copy of each example with that install. No
// example names the app, so this is also the check that an agents folder
// works with no node_modules, by its path and by a link. Then it starts
// `tiller dev` and loads the console and the fixture agents. A file that the
// package leaves out, or a type that only resolves inside this repository,
// fails here.
//
// Run it with `bun run pack:check`. It needs the network for `bun install`,
// or a warm Bun cache, and Postgres 17 for `tiller dev` (on PATH or in
// PG_BIN).

import { $ } from "bun"
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

import { FAKE_SOURCE_MARK } from "../web/src/api/fake-source/mark"

const root = resolve(import.meta.dir, "..")

/**
 * The wait for new releases in the bunfig.toml of the repo, in seconds. The
 * example copies live outside the repo, so `bun install` there gets it as a
 * flag: a version published minutes ago can still answer 404 for its tarball.
 */
const bunfig = Bun.TOML.parse(
  await Bun.file(join(root, "bunfig.toml")).text(),
) as { install?: { minimumReleaseAge?: unknown } }
const releaseAge = bunfig.install?.minimumReleaseAge
if (typeof releaseAge !== "number") {
  throw new Error("bunfig.toml sets no install.minimumReleaseAge")
}
const packageName = "@jrnxf/tiller"

// Each example project, and the ids that `tiller check` prints for it.
const examples = [
  { name: "starter", ids: "hello" },
  { name: "daily-digest", ids: "daily-digest" },
] as const

// Files of the app that a command reads at run time, not through an import.
// The type check and the tests of the starter do not read them.
const runtimeFiles = [
  "web/dist/index.html",
  "sandbox/Containerfile",
  "platform/db/migrations/0001_init.sql",
  "scripts/fake-service.ts",
  "tests/fixtures/agents/echo/agent.ts",
  "tests/fixtures/sdk/echo-read.jsonl",
  "dist/types/platform/define/index.d.ts",
]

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

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const address = server.address()
  await new Promise<void>((done) => server.close(() => done()))
  if (address === null || typeof address === "string") fail("no free port")
  return address.port
}

/**
 * Polls a URL until it answers 200, for up to `ms` milliseconds. Stops at
 * once when the process that should serve it has exited. With
 * `redirect: "manual"`, a redirect is the answer too.
 */
async function waitFor(
  url: string,
  ms: number,
  server: { exitCode: number | null },
  init: { headers?: Record<string, string>; redirect?: "manual" } = {},
): Promise<Response> {
  const end = Date.now() + ms
  for (;;) {
    if (server.exitCode !== null) {
      fail(`the service exited with code ${server.exitCode}`)
    }
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(2_000),
      })
      if (response.ok) return response
      if (init.redirect === "manual" && response.status === 303) {
        return response
      }
    } catch {
      // Not listening yet.
    }
    if (Date.now() > end) fail(`${url} did not answer in ${ms} ms`)
    await Bun.sleep(200)
  }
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

  // The app on its own, as an owner installs it. Its bin comes first on PATH,
  // so the scripts of the examples run this `tiller`.
  const app = join(work, "app")
  const installed = join(app, "node_modules", packageName)
  const bin = join(app, "node_modules/.bin")
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }

  await step("install", async () => {
    await mkdir(app)
    await writeFile(join(app, "package.json"), "{}\n")
    await $`bun add ${tarball} --minimum-release-age=${releaseAge}`
      .cwd(app)
      .quiet()
  })

  for (const example of examples) {
    const project = join(work, example.name)

    await step(`${example.name}: copy`, async () => {
      await cp(join(root, "examples", example.name), project, {
        recursive: true,
        filter: (source) => !source.includes("node_modules"),
      })
    })

    await step(`${example.name}: install`, async () => {
      await $`bun install --minimum-release-age=${releaseAge}`
        .cwd(project)
        .quiet()
    })

    await step(`${example.name}: typecheck`, async () => {
      await $`bun run typecheck`.cwd(project).env(env).quiet()
    })

    await step(`${example.name}: test`, async () => {
      await $`bun run test`.cwd(project).env(env).quiet()
    })

    await step(`${example.name}: tiller check`, async () => {
      const output = await $`bun run check`.cwd(project).env(env).text()
      if (output.trim() !== example.ids) {
        fail(
          `tiller check printed ${JSON.stringify(output)}, not "${example.ids}"`,
        )
      }
    })
  }

  await step("a linked config folder with no node_modules", async () => {
    const home = join(work, "home")
    const agents = join(work, "dotfiles/agents")
    await cp(join(root, "examples/starter/agents"), agents, { recursive: true })
    await mkdir(join(home, ".config/tiller"), { recursive: true })
    await symlink(agents, join(home, ".config/tiller/agents"))
    const owner = {
      ...env,
      HOME: home,
      TILLER_AGENTS: "",
      XDG_CONFIG_HOME: "",
    }
    const ids = await $`tiller check`.cwd(home).env(owner).text()
    if (ids.trim() !== "hello") {
      fail(`tiller check printed ${JSON.stringify(ids)}, not "hello"`)
    }
    await $`tiller test`.cwd(home).env(owner).quiet()
  })

  await step("files of the package", async () => {
    // Every built console file and every migration, so a later file that
    // the files list of package.json leaves out fails here.
    const required = [
      ...runtimeFiles,
      ...(await inventory("web/dist")),
      ...(await inventory("platform/db/migrations")),
    ]
    for (const file of required) {
      if (!(await exists(join(installed, file)))) {
        fail(`${file} is not in the installed package`)
      }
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
    // zod is a peer dependency: an install has one copy, which the app shares
    // with the agents (platform/agent-imports.ts).
    if (await exists(join(installed, "node_modules", "zod", "package.json"))) {
      fail("the package installed its own copy of zod")
    }
  })

  await step("the console leaves out the fake thread source", async () => {
    // The fake source runs in dev and test builds only (thread screens spec
    // 6.3, item 9). Its mark in a built file means a production import.
    for (const file of await inventory("web/dist")) {
      if (
        (await Bun.file(join(root, file)).text()).includes(FAKE_SOURCE_MARK)
      ) {
        fail(`${file} holds the fake thread source`)
      }
    }
  })

  await step("tiller dev serves the console", async () => {
    const port = await freePort()
    // The bin of the package, as the host doc runs it, with no `bun run`
    // between, so the stop signal reaches the service.
    const dev = Bun.spawn(["bun", join(bin, "tiller"), "dev"], {
      cwd: app,
      env: { ...process.env, LISTEN_PORT: String(port), FAKE_DELAY_MS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    })
    try {
      const origin = `http://127.0.0.1:${port}`
      const page = await (await waitFor(`${origin}/`, 60_000, dev)).text()
      if (!page.includes('<div id="root">')) {
        fail("the console page is not the built index.html")
      }
      // Each /api/ route needs a credential: sign in as the dev browser does.
      const signIn = await waitFor(`${origin}/dev/sign-in`, 5_000, dev, {
        redirect: "manual",
      })
      const cookie = signIn.headers.get("set-cookie")?.split(";")[0]
      if (cookie === undefined) fail("tiller dev set no sign-in cookie")
      const agents = await (
        await waitFor(`${origin}/api/agents`, 5_000, dev, {
          headers: { cookie },
        })
      ).text()
      if (!agents.includes('"echo"')) {
        fail("the fixture agents of tiller dev did not load")
      }
    } catch (error) {
      // SIGTERM, so the service stops its throwaway database too.
      dev.kill("SIGTERM")
      await dev.exited
      console.error(await new Response(dev.stderr).text())
      throw error
    }
    dev.kill("SIGTERM")
    const code = await dev.exited
    if (code !== 0) {
      console.error(await new Response(dev.stderr).text())
      fail(
        `tiller dev did not stop cleanly: exit ${code}, signal ${dev.signalCode}`,
      )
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
