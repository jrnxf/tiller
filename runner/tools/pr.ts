// The pull request tools: `pr.open`, `pr.link`, `pr.read`, `pr.check_log`,
// `pr.update`, `pr.watch` and `pr.merge` (tools for threads spec, sections 5.5 and
// 5.9). Each one
// runs `gh` through the GitHub client of the runner, with the owner's
// sign-in, and `pr.open` pushes with git and the owner's git credentials.
//
// Each tool acts only on the repository of the place of the calling thread.
// The text of the agent (a title, a body, a branch) goes to `gh` and git as
// the value of a flag, as a refspec after the commit id, or through stdin, never
// through a shell. A failure comes back as one sentence of the runner,
// never the output of `gh` or git: it can hold a URL with a token.

import {
  commitShaSchema,
  formatRepository,
  parseRepository,
  type RepositoryName,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import {
  GithubError,
  pullRequestOfUrl,
  sameRepository,
  type PullRequestRead,
} from "../github/client"
import { currentBranch, GitError, originOf, pushBranch } from "../github/git"
import { refusedReason } from "../system/tools"
import { FIX_TRIES } from "../watch/watch"
import { causeId } from "./ids"
import {
  defineTool,
  fail,
  ok,
  type PullRequestAccess,
  type ToolContext,
  type ToolResult,
} from "./tool"

import type { PrLinkEvent, ThreadPlace } from "@jrnxf/tiller/chat/protocol"

/** The most lines of a log that `check_log` gives. */
export const LOG_LINES = 300

/** The most characters of one line of a log that `check_log` gives. */
export const LOG_LINE_CHARS = 2_000

/** The longest body that GitHub takes, in characters. */
const MAX_BODY = 65_536

const SIGN_IN = "Sign in to GitHub with `gh auth login` on this Mac."
const INSTALL = refusedReason("The GitHub CLI (`gh`)")

/** A sentence for the agent or the owner, as a tool result or a refusal. */
export class PrRefusal extends Error {}

/** The GitHub access of the runner, or a refusal with the sentence. */
function pullsOf(context: ToolContext): PullRequestAccess {
  return checkedPulls(context.runner.pulls)
}

/**
 * The GitHub access of the runner when `gh` is there and signed in, else a
 * refusal with the sentence. The owner's `git.push` and `pr.create` check
 * it too.
 */
export function checkedPulls(
  pulls: PullRequestAccess | null,
): PullRequestAccess {
  if (pulls === null) throw new PrRefusal(INSTALL)
  const signIn = pulls.signIn()
  if (signIn === "missing") throw new PrRefusal(INSTALL)
  if (signIn === "signed_out") throw new PrRefusal(SIGN_IN)
  return pulls
}

function placeOf(context: ToolContext): ThreadPlace {
  const own = context.runner
    .threads()
    .find((summary) => summary.id === context.caller.thread)
  if (own === undefined)
    throw new PrRefusal("This runner holds no such thread.")
  return own.place
}

/**
 * The repository of the place: the one that the place names, else the
 * GitHub repository of the `origin` remote of its folder.
 */
async function repositoryOf(place: ThreadPlace): Promise<RepositoryName> {
  if (place.repository !== undefined) {
    const named = parseRepository(place.repository)
    if (named !== null) return named
  }
  const folder = place.folder
  const origin =
    folder === undefined || folder === "" ? null : await originOf(folder)
  if (origin === null) {
    throw new PrRefusal(
      "The place of this thread has no GitHub repository: its folder has no `origin` remote on github.com.",
    )
  }
  return origin.repository
}

/** The pull request of a number, or the last one that the thread linked. */
function numberOf(
  pulls: PullRequestAccess,
  thread: string,
  repository: RepositoryName,
  number: number | undefined,
): number {
  if (number !== undefined) return number
  const last = pulls
    .rows(thread)
    .filter((row) => {
      const of = parseRepository(row.repository)
      return of !== null && sameRepository(of, repository)
    })
    .toSorted((a, b) => b.linkedAt - a.linkedAt)[0]
  if (last === undefined) {
    throw new PrRefusal(
      "This thread has no pull request. Give its number, or open one with open.",
    )
  }
  return last.number
}

/** What `read` gives the agent. */
function viewOf(
  repository: RepositoryName,
  number: number,
  read: PullRequestRead,
) {
  return {
    repository: formatRepository(repository),
    number,
    url: read.url,
    title: read.title,
    state: read.state,
    draft: read.draft,
    merge: read.merge,
    review: read.review,
    checks: read.checks.map((check) => ({
      name: check.name,
      state: check.state,
    })),
  }
}

/** Runs the work of a tool, and turns each known failure into a sentence. */
async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work()
  } catch (error) {
    if (
      error instanceof PrRefusal ||
      error instanceof GithubError ||
      error instanceof GitError
    ) {
      return fail(error.message)
    }
    throw error
  }
}

/** Links a pull request to the calling thread, and asks the watch to read. */
async function link(
  thread: string,
  pulls: PullRequestAccess,
  repository: RepositoryName,
  number: number,
  read: PullRequestRead,
  by: PrLinkEvent["by"],
) {
  const event: PrLinkEvent = {
    type: "pr.link",
    repository: formatRepository(repository),
    number,
    url: read.url,
    title: read.title,
    by,
  }
  // False when the thread has it already: the link stays as it was.
  await pulls.link(thread, event, read)
  pulls.poke(thread)
}

/** What the push of a place needs (owner git spec 5.3). */
type PlacePush = {
  pulls: PullRequestAccess
  place: ThreadPlace
  /** The branch to merge into. The default branch when left out. */
  base?: string
  /** The `HEAD` that the owner saw. The push refuses another one. */
  head?: string
  signal?: AbortSignal
}

/**
 * Pushes the branch of the folder of a place to its `origin`, with
 * `pushBranch`. The agent's `open` tool and the owner's `git.push` and
 * `pr.create` share it, so the safe flags, the default branch refusal and
 * the base stay one path. It throws a `PrRefusal`, a `GithubError` or a
 * `GitError`.
 */
export async function pushPlace(request: PlacePush) {
  const { pulls, place, signal } = request
  const folder = place.folder
  if (folder === undefined || folder === "") {
    throw new PrRefusal("The place of this thread has no folder to push.")
  }
  const origin = await originOf(folder)
  if (origin === null) {
    throw new PrRefusal("The folder needs an origin remote on github.com.")
  }
  const repository =
    place.repository === undefined
      ? origin.repository
      : parseRepository(place.repository)
  if (repository === null || !sameRepository(origin.repository, repository)) {
    throw new PrRefusal(
      "The folder needs an origin remote on github.com that matches the repository of this thread.",
    )
  }
  const branch = await currentBranch(folder)
  if (branch === null) {
    throw new PrRefusal(
      "The folder has no branch checked out. Make a branch with `git switch -c <name>`, commit your work there, then try again.",
    )
  }
  const { base, tracked } = await pushBranch({
    folder,
    url: origin.url,
    branch,
    ...(signal === undefined ? {} : { signal }),
    ...(request.head === undefined ? {} : { head: request.head }),
    async checkedBase() {
      const main = await pulls.github.defaultBranch(repository)
      if (branch === main) {
        throw new PrRefusal(
          `The folder is on ${main}, the default branch. Make a branch with \`git switch -c <name>\`, commit your work there, then try again.`,
        )
      }
      const base = request.base ?? main
      if (base === branch) {
        throw new PrRefusal(
          `The branch ${branch} is the base too. Make a branch for your work first.`,
        )
      }
      return base
    },
  })
  return { repository, branch, base, tracked }
}

/** What a pull request of a place needs. */
type PlacePullRequest = PlacePush & {
  /** The thread that the pull request links to. */
  thread: string
  title: string
  body: string
  draft: boolean
}

/**
 * Pushes the branch of a place, opens a pull request of it and links it to
 * the thread (owner git spec 5.3). The agent's `open` tool and the owner's
 * `pr.create` share it. It throws as `pushPlace` does.
 */
export async function openPullRequest(request: PlacePullRequest) {
  const { pulls, thread, title, body, draft, signal } = request
  const { repository, branch, base, tracked } = await pushPlace(request)
  const made = await pulls.github.create(
    repository,
    { head: branch, base, title, body, draft },
    signal,
  )
  // The first read of the row. With no answer, what the runner knows.
  const read = await pulls.github
    .read(repository, made.number, signal)
    .catch((): PullRequestRead => ({
      title,
      url: made.url,
      state: "open",
      draft,
      merge: "unknown",
      review: null,
      checks: [],
      autoMerge: false,
    }))
  await link(thread, pulls, repository, made.number, read, "open")
  return {
    number: made.number,
    url: made.url,
    state: read.state,
    draft: read.draft,
    tracked,
  }
}

const numberInput = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "The number of the pull request. The last one of this thread by default.",
  )

export const prOpen = defineTool({
  name: "open",
  description:
    "Pushes the branch of your folder to origin, with the git credentials of this Mac, and opens a pull request of it on GitHub. It links the pull request to this thread. Commit your work on a branch first: it refuses the default branch, and a branch with no commit ahead of the base. It never forces a push.",
  input: z.object({
    title: z.string().trim().min(1).max(256),
    body: z.string().max(MAX_BODY).default(""),
    draft: z.boolean().default(false),
    base: z
      .string()
      .optional()
      .describe("The branch to merge into. The default branch by default."),
  }),
  changes: true,
  handler(input, context) {
    return guarded(async () => {
      const opened = await openPullRequest({
        pulls: pullsOf(context),
        thread: context.caller.thread,
        place: placeOf(context),
        title: input.title,
        body: input.body,
        draft: input.draft,
        ...(input.base === undefined ? {} : { base: input.base }),
        signal: context.signal,
      })
      return ok({
        number: opened.number,
        url: opened.url,
        state: opened.state,
        draft: opened.draft,
        ...(!opened.tracked
          ? { warning: "Git could not set the upstream of the branch." }
          : {}),
      })
    })
  },
})

export const prLink = defineTool({
  name: "link",
  description:
    "Links a pull request that exists to this thread, by its number or its link. It must be in the repository of this thread. Gives the same as read.",
  input: z.object({
    number: z.number().int().positive().optional(),
    url: z.string().optional().describe("https://github.com/owner/name/pull/n"),
  }),
  changes: true,
  handler(input, context) {
    return guarded(async () => {
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      let number = input.number
      if (input.url !== undefined) {
        const named = pullRequestOfUrl(input.url)
        if (named === null) {
          throw new PrRefusal(
            "That is not a link of a pull request: https://github.com/owner/name/pull/n.",
          )
        }
        if (!sameRepository(named.repository, repository)) {
          throw new PrRefusal(
            `That pull request is in ${formatRepository(named.repository)}, not in ${formatRepository(repository)}, the repository of this thread. A thread links only pull requests of its own repository.`,
          )
        }
        if (number !== undefined && number !== named.number) {
          throw new PrRefusal("The number and the link name two pull requests.")
        }
        number = named.number
      }
      if (number === undefined) throw new PrRefusal("Give a number or a link.")
      const read = await pulls.github.read(repository, number)
      await link(context.caller.thread, pulls, repository, number, read, "link")
      return ok(viewOf(repository, number, read))
    })
  },
})

export const prRead = defineTool({
  name: "read",
  description:
    "Reads a pull request of the repository of this thread live from GitHub: its state, the draft mark, the merge state, the review state, and each check with its state.",
  input: z.object({ number: numberInput }),
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      const number = numberOf(
        pulls,
        context.caller.thread,
        repository,
        input.number,
      )
      const read = await pulls.github.read(repository, number)
      pulls.poke(context.caller.thread)
      return ok(viewOf(repository, number, read))
    })
  },
})

export const prCheckLog = defineTool({
  name: "check_log",
  description: `Gives the log of the failed steps of a failed check of a pull request: the last ${LOG_LINES} lines, each cut at ${LOG_LINE_CHARS} characters.`,
  input: z.object({
    number: numberInput,
    check: z
      .string()
      .min(1)
      .max(500)
      .describe("The name of the check, as read gives it."),
  }),
  changes: false,
  handler(input, context) {
    return guarded(async () => {
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      const number = numberOf(
        pulls,
        context.caller.thread,
        repository,
        input.number,
      )
      const log = await pulls.github.failedLog(repository, number, input.check)
      const lines = log.text.replace(/\n$/, "").split("\n")
      // The runner kept only the end of a long log: its first line is a
      // part of a line.
      if (log.cut) lines.shift()
      const kept = lines.slice(-LOG_LINES)
      const longLines = kept.filter((line) => line.length > LOG_LINE_CHARS)
      const notes = [
        ...(log.cut || lines.length > LOG_LINES
          ? ["The start of the log is left out."]
          : []),
        ...(longLines.length > 0
          ? [
              `${longLines.length} lines are cut at ${LOG_LINE_CHARS} characters.`,
            ]
          : []),
      ]
      return ok({
        check: input.check,
        lines: kept.length,
        ...(notes.length > 0 ? { cut: notes.join(" ") } : {}),
        log: kept
          .map((line) =>
            line.length > LOG_LINE_CHARS
              ? `${line.slice(0, LOG_LINE_CHARS)}…`
              : line,
          )
          .join("\n"),
      })
    })
  },
})

export const prUpdate = defineTool({
  name: "update",
  description:
    "Edits the title or the body of a pull request of the repository of this thread, or marks a draft ready for review with ready true. Gives the same as read.",
  input: z.object({
    number: numberInput,
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().max(MAX_BODY).optional(),
    ready: z
      .boolean()
      .optional()
      .describe("True marks a draft ready for review."),
  }),
  changes: true,
  handler(input, context) {
    return guarded(async () => {
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      const number = numberOf(
        pulls,
        context.caller.thread,
        repository,
        input.number,
      )
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.ready !== true
      ) {
        throw new PrRefusal("Give a title, a body, or ready true.")
      }
      if (input.title !== undefined || input.body !== undefined) {
        await pulls.github.edit(repository, number, {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.body === undefined ? {} : { body: input.body }),
        })
      }
      if (input.ready === true) await pulls.github.ready(repository, number)
      const read = await pulls.github.read(repository, number)
      pulls.poke(context.caller.thread)
      return ok(viewOf(repository, number, read))
    })
  },
})

export const prWatch = defineTool({
  name: "watch",
  description:
    "Turns auto-fix on or off for a linked pull request of this thread. With it on, the runner sends you each failed check of the pull request to fix, at most 3 tries in a row. Gives the watch state.",
  input: z.strictObject({
    number: numberInput,
    fix: z.boolean().describe("True turns auto-fix on, false turns it off."),
  }),
  changes: true,
  handler(input, context) {
    return guarded(async () => {
      const { runner, caller, toolUseId } = context
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      const thread = caller.thread
      const number = numberOf(pulls, thread, repository, input.number)
      const name = formatRepository(repository).toLowerCase()
      const rowOf = () =>
        pulls
          .rows(thread)
          .find((r) => r.repository === name && r.number === number)
      if (rowOf() === undefined)
        return fail("This pull request is not linked to this thread.")
      const receipt = await runner.command({
        type: "pr.fix",
        thread,
        repository: name,
        number,
        on: input.fix,
        // The agent's turn: it keeps the tries of the pull request.
        from: { kind: "thread", thread, toolUseId: toolUseId ?? "" },
        id:
          toolUseId === null
            ? crypto.randomUUID()
            : causeId(`pr.watch:${thread}:${toolUseId}`),
      })
      if (receipt.state === "refused") return fail(receipt.reason.message)
      const row = rowOf()
      return ok({
        number,
        fix: row?.autoFix ?? input.fix,
        tries: row?.tries ?? 0,
        triesLimit: row?.autoFix === true ? FIX_TRIES : null,
      })
    })
  },
})

export const prMerge = defineTool({
  name: "merge",
  description:
    "Ask the owner to merge a linked pull request now or when checks pass. Each call needs a new approval.",
  input: z.strictObject({
    number: numberInput,
    when: z.enum(["now", "green"]),
  }),
  // Even a driver that allows all tools needs the owner’s approval here.
  changes: "approval",
  handler(input, context) {
    return guarded(async () => {
      const { runner, caller, toolUseId, signal } = context
      const pulls = pullsOf(context)
      const repository = await repositoryOf(placeOf(context))
      const thread = caller.thread
      const number = numberOf(pulls, thread, repository, input.number)
      const name = formatRepository(repository).toLowerCase()
      const linked = pulls
        .rows(thread)
        .some((r) => r.repository === name && r.number === number)
      if (!linked)
        return fail("This pull request is not linked to this thread.")
      const read = await pulls.github.read(repository, number)
      const head = read.head
      if (
        read.state !== "open" ||
        !head ||
        !commitShaSchema.safeParse(head).success
      )
        return fail("GitHub gave no open pull request with a head commit.")
      const { when } = input
      if (signal.aborted) return fail("The calling turn ended.")
      try {
        const reply = await runner.ask(thread, caller.turn, {
          step: null,
          toolName: "mcp__pr__merge",
          toolUseId: toolUseId ?? "",
          input: { number, when },
          reason: null,
          question: `Merge ${name}#${number} ${when === "green" ? "when checks pass" : "now"}?`,
          effect:
            when === "green"
              ? "This Mac merges this commit when its checks pass. A later push cancels it."
              : "This merges the pull request on GitHub.",
          fields: [],
          body: null,
          calls: 1,
          pullRequest: {
            repository: name,
            number,
            title: read.title,
            head,
            base: null,
            body: "",
          },
        })
        if (reply.answer !== "approve")
          return fail("The owner did not approve the merge.")
      } catch {
        return fail("The merge approval closed without an answer.")
      }
      if (signal.aborted) return fail("The calling turn ended.")
      const receipt = await runner.command({
        type: "pr.merge",
        thread,
        repository: name,
        number,
        when,
        head,
        id:
          toolUseId === null
            ? crypto.randomUUID()
            : causeId(`pr.merge:${thread}:${toolUseId}`),
      })
      return receipt.state === "refused"
        ? fail(receipt.reason.message)
        : ok({ number, when, head })
    })
  },
})

/** The pull request tools, in the order of `tools/list`. */
export const prTools = [
  prOpen,
  prLink,
  prRead,
  prCheckLog,
  prUpdate,
  prWatch,
  prMerge,
]
