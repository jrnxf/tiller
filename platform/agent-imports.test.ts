// The agents folder of an owner, such as ~/.config/tiller/agents, has no
// node_modules above it. Each test runs the real command on such a folder.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
let home: string

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "tiller-home-"))
})

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

async function tiller(command: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(["bun", join(root, "platform/cli.ts"), command], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, stdout, stderr }
}

// Bug: an agent in a folder with no node_modules cannot import the app.
test("an agent and its test load from the config folder with no node_modules", async () => {
  cpSync(
    join(root, "examples/starter/agents"),
    join(home, ".config/tiller/agents"),
    { recursive: true },
  )
  expect(await tiller("check")).toEqual({
    code: 0,
    stdout: "hello\n",
    stderr: "",
  })
  const run = await tiller("test")
  expect(run.stderr).toContain("1 pass")
  expect(run.code).toBe(0)
})

// Bug: a mail component that uses a React hook crashes the render, because the
// app renders it with another copy of React than the one of the project.
test("a mail component of a project with its own React can use a hook", async () => {
  const project = join(home, "mail")
  cpSync(
    join(root, "node_modules/react"),
    join(project, "node_modules/react"),
    {
      recursive: true,
    },
  )
  mkdirSync(join(project, "agents/mail"), { recursive: true })
  writeFileSync(
    join(project, "agents/mail/mail.test.ts"),
    `import { renderMailHtml } from "@jrnxf/tiller/mail"
import { expect, test } from "bun:test"
import { createElement, useMemo } from "react"

function Total() {
  return createElement("p", null, useMemo(() => "total 3", []))
}

test("renders", async () => {
  expect(await renderMailHtml(createElement(Total))).toContain("total 3")
})
`,
  )
  const run = await tiller("test", { TILLER_AGENTS: join(project, "agents") })
  expect(run.stderr).toContain("1 pass")
  expect(run.code).toBe(0)
})

// Bug: an unknown import in an agent is installed from npm.
test("an unknown import in an agent fails the load, and Bun asks the registry for nothing", async () => {
  const agents = join(home, "typo")
  mkdirSync(join(agents, "typo"), { recursive: true })
  writeFileSync(
    join(agents, "typo/agent.ts"),
    `import pad from "left-pad"\nexport default pad\n`,
  )
  const asked: string[] = []
  const registry = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      asked.push(new URL(request.url).pathname)
      return new Response("Not found", { status: 404 })
    },
  })
  try {
    const run = await tiller("check", {
      TILLER_AGENTS: agents,
      BUN_CONFIG_REGISTRY: registry.url.href,
      BUN_INSTALL_CACHE_DIR: join(home, "cache"),
    })
    expect(asked).toEqual([])
    expect(run.stderr).toContain(
      "Agent file typo/agent.ts failed to load: Cannot find package 'left-pad'",
    )
    expect(run.code).toBe(1)
  } finally {
    await registry.stop(true)
  }
})
