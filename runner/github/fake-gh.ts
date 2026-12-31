// A fake `gh` program for the tests of the watch. `makeFakeGh` writes a
// small `gh` that runs this file with Bun. It answers from a JSON state
// file that the test writes, and adds each call to a calls file, one JSON
// line each, so a test sees the arguments that the client gave.
//
// It answers `gh auth status` by `auth`, and `gh api graphql` by the
// variables of the query: `number` reads a pull request of `pulls`,
// `branch` finds one in `heads`. A read in `hang` never answers. It
// answers `gh run view --job=<id> --log-failed` from `logs`. A query or a
// body through stdin is in the call too. A GraphQL call through stdin
// answers the review thread reads and writes from `threads`, `gh run view
// <id> --json=...` answers from `runs`, and the jobs route from `runJobs`.
// The read of a repository for its events answers from `repositories`.
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type FakeGhState = {
  /** `offline`: signed in, and each call finds no network. */
  auth: "signed_in" | "signed_out" | "offline"
  /** The URL printed by a successful gh pr create. */
  createUrl?: string
  /** The merge methods that the repository allows. */
  methods?: string[]
  /** The default branch of each repository. */
  defaultBranch?: string
  /** `owner/name#number`: the pull request node of the GraphQL answer. */
  pulls?: Record<string, Record<string, unknown>>
  /** `owner/name:branch`: the open pull requests of a head branch. */
  heads?: Record<string, Record<string, unknown>[]>
  /** `owner/name#number` of reads that never answer. */
  hang?: string[]
  /** The job id: the failed log, as one line written `count` times. */
  logs?: Record<string, { line: string; count: number }>
  /** The review threads by id: the node that the id check reads. */
  threads?: Record<
    string,
    {
      repository: string
      number: number
      path?: string
      line?: number | null
      resolved?: boolean
      viewerCanResolve?: boolean
      viewerCanUnresolve?: boolean
    }
  >
  /**
   * `owner/name`: the repository node that the read for the events gives.
   * `refs` holds the node of each branch by its full name, and `errors` is
   * what GitHub says of the parts that it could not read. A repository
   * that is not here is one that the sign-in cannot read.
   */
  repositories?: Record<
    string,
    { refs?: Record<string, unknown>; errors?: unknown[] } & Record<
      string,
      unknown
    >
  >
  /** The login of the sign-in. */
  viewer?: string
  /** The workflow runs by id. */
  runs?: Record<string, { attempt: number; status: string }>
  /** The jobs of each workflow run by id. */
  runJobs?: Record<
    string,
    { id: number; name: string; conclusion: string | null; labels: string[] }[]
  >
  /**
   * The writes that fail: `reply:<thread>`, `resolve:<thread>`, or
   * `comment`.
   */
  failing?: string[]
  /** `gh pr comment` posts and prints no link. */
  commentNoLink?: boolean
}

export type FakeGhCall = {
  args: string[]
  pid: number
  /** What the call got on stdin, when it read it. */
  input?: string
}

export type FakeGh = {
  /** The folder of the fake `gh`, for the data folder of the client. */
  folder: string
  /** The path of the fake `gh`. */
  path: string
  /** The environment that points it at its state. */
  env: Record<string, string>
  set(state: FakeGhState): void
  calls(): FakeGhCall[]
}

/** Writes a fake `gh` and its state in a folder. */
export function makeFakeGh(folder: string, state: FakeGhState): FakeGh {
  const path = join(folder, "gh")
  const stateFile = join(folder, "gh-state.json")
  const callsFile = join(folder, "gh-calls.jsonl")
  writeFileSync(
    path,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(import.meta.path)} "$@"\n`,
  )
  chmodSync(path, 0o755)
  writeFileSync(callsFile, "")
  const fake: FakeGh = {
    folder,
    path,
    env: {
      FAKE_GH_STATE: stateFile,
      FAKE_GH_CALLS: callsFile,
      // The client reads no login of the machine that runs the tests.
      GH_CONFIG_DIR: join(folder, "gh-config"),
    },
    set(next) {
      writeFileSync(stateFile, JSON.stringify(next))
    },
    calls() {
      // A fake that runs now can be in the middle of its append. Only a
      // line with its line break is whole, so the last piece is left out.
      const lines = readFileSync(callsFile, "utf8").split("\n").slice(0, -1)
      return lines.map((line) => JSON.parse(line) as FakeGhCall)
    },
  }
  fake.set(state)
  return fake
}

/** The `-f` and `-F` fields of a `gh api` call. */
function fieldsOf(args: readonly string[]): Map<string, string> {
  const fields = new Map<string, string>()
  for (let i = 0; i < args.length - 1; i += 1) {
    const flag = args[i]
    if (flag === "--") break
    if (flag !== "-f" && flag !== "-F") continue
    const field = args[i + 1] ?? ""
    const at = field.indexOf("=")
    fields.set(field.slice(0, at), field.slice(at + 1))
    i += 1
  }
  return fields
}

/** Writes a GraphQL answer with its data, and gives the exit code. */
function answer(data: unknown) {
  process.stdout.write(JSON.stringify({ data }))
  return 0
}

/** The answer of a GraphQL call whose query came through stdin. */
async function graphqlOfInput(
  state: FakeGhState,
  request: { query?: string; variables?: Record<string, unknown> },
): Promise<number> {
  const query = request.query ?? ""
  const variables = request.variables ?? {}
  const thread = String(variables.thread ?? "")
  const failing = new Set(state.failing ?? [])
  if (query.includes("query RepositoryEvents(")) {
    const name = `${String(variables.owner)}/${String(variables.name)}`
    const found = state.repositories?.[name]
    const head = {
      rateLimit: { cost: 1, remaining: 4990 },
      viewer: { login: state.viewer ?? "octocat" },
    }
    if (found === undefined) {
      const message = `Could not resolve to a Repository with the name '${name}'.`
      process.stdout.write(
        JSON.stringify({
          data: { ...head, repository: null },
          errors: [{ type: "NOT_FOUND", path: ["repository"], message }],
        }),
      )
      process.stderr.write(`gh: ${message}\n`)
      return 1
    }
    const { refs = {}, errors, ...repository } = found
    // Only the parts of the query, as GitHub does.
    for (const part of ["pullRequests", "issues"]) {
      if (!query.includes(`${part}(`)) {
        delete repository[part]
        continue
      }
      const list = repository[part] as { nodes?: unknown[]; pageInfo?: object }
      const size = part === "issues" ? 20 : 50
      if (!Array.isArray(list?.nodes) || list.nodes.length <= size) continue
      const start = Number(variables[part] ?? 0)
      const end = start + size
      repository[part] = {
        nodes: list.nodes.slice(start, end),
        pageInfo: {
          hasNextPage: list.nodes.length > end,
          endCursor: String(end),
        },
      }
    }
    for (const [key, ref] of Object.entries(variables)) {
      if (/^b\d+$/.test(key)) repository[key] = refs[String(ref)] ?? null
    }
    await Bun.write(
      Bun.stdout,
      JSON.stringify({ data: { ...head, repository }, errors }),
    )
    return errors === undefined ? 0 : 1
  }
  if (typeof variables.number === "number") {
    const key = `${String(variables.owner)}/${String(variables.name)}#${variables.number}`
    const pullRequest = state.pulls?.[key] ?? null
    // A large answer must reach the pipe before the exit.
    await Bun.write(
      Bun.stdout,
      JSON.stringify({
        data: { rateLimit: { cost: 1 }, repository: { pullRequest } },
      }),
    )
    return 0
  }
  if (query.includes("nodes(ids:")) {
    const ids = Array.isArray(variables.ids) ? variables.ids.map(String) : []
    const nodes = ids.map((id) => {
      const one = state.threads?.[id]
      if (one === undefined) return null
      return {
        __typename: "PullRequestReviewThread",
        id,
        isResolved: one.resolved ?? false,
        path: one.path ?? "src/a.ts",
        line: one.line ?? 1,
        // As GitHub does: a resolved thread cannot be resolved again.
        viewerCanResolve: (one.viewerCanResolve ?? true) && !one.resolved,
        viewerCanUnresolve: one.viewerCanUnresolve ?? true,
        pullRequest: {
          number: one.number,
          repository: { nameWithOwner: one.repository },
        },
      }
    })
    if (nodes.includes(null)) {
      // As GitHub does: the data with a null, and an error, and gh fails.
      process.stdout.write(
        JSON.stringify({
          data: { nodes },
          errors: [
            { type: "NOT_FOUND", message: "Could not resolve to a node" },
          ],
        }),
      )
      process.stderr.write("gh: Could not resolve to a node\n")
      return 1
    }
    return answer({ nodes })
  }
  if (query.includes("addPullRequestReviewThreadReply")) {
    if (failing.has(`reply:${thread}`)) {
      process.stderr.write("gh: Something went wrong\n")
      return 1
    }
    const of = state.threads?.[thread]
    return answer({
      addPullRequestReviewThreadReply: {
        comment: {
          url: `https://github.com/${of?.repository}/pull/${of?.number}#discussion_${thread}`,
        },
      },
    })
  }
  if (query.includes("resolveReviewThread")) {
    if (failing.has(`resolve:${thread}`)) {
      process.stderr.write("gh: Something went wrong\n")
      return 1
    }
    const resolved = !query.includes("unresolveReviewThread")
    return answer({ thread: { isResolved: resolved } })
  }
  return 2
}

/** Reads stdin when the arguments say that it holds a body or a query. */
async function inputOf(args: readonly string[]): Promise<string | undefined> {
  const fromStdin =
    args.includes("--body-file=-") ||
    args.some((arg, at) => arg === "--input" && args[at + 1] === "-")
  return fromStdin ? await Bun.stdin.text() : undefined
}

async function main(args: string[]): Promise<number> {
  const stateFile = process.env.FAKE_GH_STATE ?? ""
  const callsFile = process.env.FAKE_GH_CALLS ?? ""
  const input = await inputOf(args)
  appendFileSync(
    callsFile,
    `${JSON.stringify({ args, pid: process.pid, ...(input === undefined ? {} : { input }) })}\n`,
  )
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as FakeGhState
  if (args[0] === "auth" && args[1] === "status") {
    if (state.auth === "signed_in") return 0
    if (state.auth === "offline") {
      process.stderr.write("The token in keyring is invalid.\n")
      return 1
    }
    process.stderr.write(
      "You are not logged into any GitHub hosts. To log in, run: gh auth login\n",
    )
    return 1
  }
  if (args[0] === "pr" && args[1] === "create" && state.createUrl) {
    process.stdout.write(`${state.createUrl}\n`)
    return 0
  }
  if (args[0] === "pr" && args[1] === "ready") return 0
  if (args[0] === "pr" && args[1] === "merge") return 0
  if (args[0] === "pr" && args[1] === "comment") {
    if (state.failing?.includes("comment")) {
      process.stderr.write("gh: Something went wrong\n")
      return 1
    }
    if (!state.commentNoLink) {
      process.stdout.write(
        `https://github.com/acme/widgets/pull/${args[2]}#issuecomment-1\n`,
      )
    }
    return 0
  }
  if (args[0] === "run" && args[1] === "rerun") return 0
  if (
    args[0] === "run" &&
    args[1] === "view" &&
    args.includes("--json=attempt,status")
  ) {
    const run = state.runs?.[args[2] ?? ""]
    if (run === undefined) return 1
    process.stdout.write(JSON.stringify(run))
    return 0
  }
  const runId = /\/actions\/runs\/([0-9]+)\/jobs/.exec(args.at(-1) ?? "")?.[1]
  if (args[0] === "api" && runId !== undefined) {
    process.stdout.write(JSON.stringify({ jobs: state.runJobs?.[runId] ?? [] }))
    return 0
  }
  if (args[0] === "run" && args[1] === "view") {
    const job = args.find((arg) => arg.startsWith("--job="))?.slice(6) ?? ""
    const log = state.logs?.[job]
    if (log === undefined) return 1
    const chunk = `${log.line}\n`
    for (let i = 0; i < log.count; i += 1) {
      // Each write waits for the reader, as `gh` does on a pipe.
      await Bun.write(Bun.stdout, chunk)
    }
    return 0
  }
  const endpoint = args[0] === "api" ? args.at(-1) : undefined
  if (endpoint !== "graphql" && endpoint !== "rate_limit") return 2
  if (state.auth === "offline") {
    process.stderr.write("error connecting to api.github.com\n")
    return 1
  }
  if (state.auth !== "signed_in") {
    process.stderr.write("gh: To use GitHub CLI, run: gh auth login\n")
    return 4
  }
  if (endpoint === "rate_limit") return 0
  if (input !== undefined) {
    return await graphqlOfInput(
      state,
      JSON.parse(input) as Record<string, never>,
    )
  }
  const fields = fieldsOf(args)
  const repository = `${fields.get("owner")}/${fields.get("name")}`
  const number = fields.get("number")
  if (number !== undefined) {
    const key = `${repository}#${number}`
    if (state.hang?.includes(key)) {
      await Bun.sleep(3_600_000)
    }
    const pullRequest = state.pulls?.[key] ?? null
    // A large answer must reach the pipe before the exit.
    await Bun.write(
      Bun.stdout,
      JSON.stringify({
        data: { rateLimit: { cost: 1 }, repository: { pullRequest } },
      }),
    )
    return 0
  }
  const methods = state.methods ?? ["squash", "merge", "rebase"]
  const branch = fields.get("branch") ?? ""
  process.stdout.write(
    JSON.stringify({
      data: {
        rateLimit: { cost: 1 },
        repository: {
          squashMergeAllowed: methods.includes("squash"),
          mergeCommitAllowed: methods.includes("merge"),
          rebaseMergeAllowed: methods.includes("rebase"),
          defaultBranchRef: { name: state.defaultBranch ?? "main" },
          pullRequests: {
            nodes: state.heads?.[`${repository}:${branch}`] ?? [],
          },
        },
      },
    }),
  )
  return 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
