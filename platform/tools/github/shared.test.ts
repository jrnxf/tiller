import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"

import { memoryStore } from "../kv"
import { githubChecks } from "./checks"
import { githubContent } from "./content"
import { configClient } from "./shared"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"

import type { ToolContext } from "../../define"

const repo = "example-owner/example-repo"
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" })

const context: ToolContext = {
  run: { id: "run-1" },
  agent: { id: "watcher" },
  toolCall: { id: "call-1" },
  store: memoryStore(),
}

// The default tools read their settings from the environment.
const settings = {
  DATABASE_URL: "postgres://example.com/tiller",
  PUBLIC_ORIGIN: "https://example.com",
  GITHUB_APP_ID: "123456",
  GITHUB_APP_PRIVATE_KEY: Buffer.from(pem).toString("base64"),
}

const realEnv = { ...process.env }
const realFetch = globalThis.fetch
let github: FakeGitHub

beforeEach(() => {
  github = startFakeGitHub({ installed: [repo] })
  Object.assign(process.env, settings)
  // The default client calls the API of GitHub. The fake answers it.
  globalThis.fetch = ((input, init) =>
    realFetch(
      String(input).replace("https://api.github.com", github.url),
      init,
    )) as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = realFetch
  for (const name of Object.keys(settings)) {
    if (realEnv[name] === undefined) delete process.env[name]
    else process.env[name] = realEnv[name]
  }
  await github.stop()
})

describe("the default GitHub tools", () => {
  // Bug: the CI triage, which reads text from outside, can get a token that
  // writes, as its tools hold the whole client of the shared App. A new call
  // here must be a read.
  test("hold a client that can only read", () => {
    expect(Object.keys(configClient()!)).toEqual(["request"])
  })

  // Bug: each set of tools keeps its own tokens, so one run asks GitHub for two
  // tokens of the same repository.
  test("share the token of a repository", async () => {
    github.route("commits", () => Response.json([]))
    github.route("commits/:ref", ({ params }) =>
      Response.json({ sha: params.ref, commit: { message: "A change" } }),
    )

    await githubChecks.history.handler(
      { repo, branch: "main", app: "example-ci", checkName: "test" },
      context,
    )
    await githubContent.diff.handler({ repo, head: "main" }, context)

    const created = github.requests.filter((call) => call.method === "POST")
    expect(created).toHaveLength(1)
  })
})
