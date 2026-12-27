// The GitHub events that start an automation (event triggers spec 5.1, 5.4
// and 5.7): the trigger that names one, the event itself with its key, and
// the report that hands events from the runner to the service. The runner,
// the service and the web app read the same shapes.
//
// GitHub ignores the case of a repository name and of a label. The schemas
// here fold both to lowercase, in a trigger and in an event. So a plain
// compare of the two is right, and so is a key.
import { z } from "zod"

import { HIDDEN_CHAR } from "./hidden"
import { isBranchName, repositoryKey } from "./repository-name"

/** The most characters of a title or a login after the clean. */
export const GITHUB_TEXT_MAX = 200

/**
 * A text that a stranger can write, such as a title or a login, on one line:
 * no line break, no other hidden character, no `<` or `>`, and at most 200
 * characters. So it cannot close the block of data that holds it.
 */
export function cleanGitHubText(text: string): string {
  const line = text
    // JavaScript does not count NEL (U+0085) as a space.
    .replaceAll(/[\s\u0085]+/g, " ")
    .replaceAll(new RegExp(HIDDEN_CHAR.source, "gu"), "")
    .replaceAll(/[<>]/g, "")
    .replaceAll(/ +/g, " ")
    .trim()
  return Array.from(line).slice(0, GITHUB_TEXT_MAX).join("").trimEnd()
}

export const gitHubEventNameSchema = z.enum([
  "pull_request.opened",
  "issue.opened",
  "label.added",
  "check.failed",
])
export type GitHubEventName = z.infer<typeof gitHubEventNameSchema>

const repository = z
  .string()
  .refine((name) => repositoryKey(name) !== null, {
    error: "Write the repository as owner/name.",
  })
  .overwrite((name) => repositoryKey(name) ?? name)

const label = z
  .string()
  .trim()
  .min(1, "Name the label.")
  .max(100, "The name of a label has at most 100 characters.")
  .refine((name) => !/\p{Cc}/u.test(name), "The label is not valid.")
  .overwrite((name) => name.toLowerCase())

// --- The trigger -------------------------------------------------------------

const from = z.enum(["writers", "anyone"])

const openedFilter = z.strictObject({
  repository,
  /** Who opened it. With none, only people with write access. */
  from: from.optional(),
  /** True: also what the owner opened. */
  mine: z.boolean().optional(),
})

const labelFilter = z.strictObject({
  repository,
  label: z.string({ error: "Name the label." }).pipe(label),
})

const checkFilter = z
  .strictObject({
    repository,
    /** With none, the default branch. */
    branch: z
      .string()
      .refine(isBranchName, "The name of the branch is not valid.")
      .optional(),
    /** True: the heads of the open pull requests, not a branch. */
    pullRequests: z.boolean().optional(),
    /** Only with `pullRequests`: `anyone` also takes those from a fork. */
    from: from.optional(),
  })
  .refine((filter) => !(filter.pullRequests && filter.branch !== undefined), {
    error: "Name a branch or choose the pull requests, not both.",
  })
  .refine((filter) => filter.pullRequests || filter.from === undefined, {
    error: "Only a check of pull requests takes who can start a run.",
  })

const github = { kind: z.literal("event"), source: z.literal("github") }

/**
 * A trigger that fires on a GitHub event. A filter is strict: a field that
 * its event does not use is refused, or the owner would think that it holds.
 */
export const eventTriggerSchema = z.discriminatedUnion("event", [
  z.looseObject({
    ...github,
    event: z.literal("pull_request.opened"),
    filter: openedFilter,
  }),
  z.looseObject({
    ...github,
    event: z.literal("issue.opened"),
    filter: openedFilter,
  }),
  z.looseObject({
    ...github,
    event: z.literal("label.added"),
    filter: labelFilter,
  }),
  z.looseObject({
    ...github,
    event: z.literal("check.failed"),
    filter: checkFilter,
  }),
])
export type EventTrigger = z.infer<typeof eventTriggerSchema>

/** A time in ms that a `Date` can hold. */
const time = z.number().int().min(0).max(8.64e15)

// --- The event ---------------------------------------------------------------

/** What each event must say, so the filter never guesses about a run. */
const FACTS = {
  "pull_request.opened": ["number", "writer", "mine"],
  "issue.opened": ["number", "writer", "mine"],
  "label.added": ["number", "label", "writer"],
  "check.failed": ["head"],
} as const satisfies Record<GitHubEventName, readonly string[]>

/**
 * One thing that happened on GitHub. A field that an event does not have is
 * absent. A `check.failed` names a branch with `defaultBranch`, or the
 * number of a pull request with `fork`.
 */
export const gitHubEventSchema = z
  .looseObject({
    event: gitHubEventNameSchema,
    /** The text that names this event: `gitHubEventKey`. */
    key: z.string().min(1).max(1000),
    /** When it happened, in ms. For `check.failed`, the time of the read. */
    at: time,
    repository,
    /** The number of the issue or the pull request. */
    number: z.number().int().positive().optional(),
    branch: z.string().min(1).max(255).optional(),
    /** The head commit, in full. */
    head: z.string().min(1).max(100).optional(),
    label: label.optional(),
    title: z.string().overwrite(cleanGitHubText).optional(),
    /** The author, or who added the label. Absent for a deleted account. */
    login: z.string().overwrite(cleanGitHubText).optional(),
    link: z.string().regex(/^https:\/\/github\.com\/[^\s<>]+$/),
    /** The repository is private. */
    private: z.boolean(),
    /**
     * The author has write access. For `label.added`: false when the author
     * added the label and has none, as an issue form does in their name.
     */
    writer: z.boolean().optional(),
    /** The author is the signed-in account of the runner. */
    mine: z.boolean().optional(),
    /** The pull request is a draft. */
    draft: z.boolean().optional(),
    /** The pull request comes from a fork. */
    fork: z.boolean().optional(),
    /** The branch is the default one of the repository. */
    defaultBranch: z.boolean().optional(),
  })
  .superRefine((event, context) => {
    const needed: (keyof typeof event)[] = [...FACTS[event.event]]
    if (event.event === "check.failed") {
      if ((event.branch === undefined) === (event.number === undefined)) {
        context.addIssue({
          code: "custom",
          message: "A failed check names a branch or a pull request.",
        })
      }
      needed.push(event.number === undefined ? "defaultBranch" : "fork")
    }
    for (const field of needed) {
      if (event[field] !== undefined) continue
      context.addIssue({
        code: "custom",
        path: [field],
        message: `The event ${event.event} needs the field ${field}.`,
      })
    }
  })
export type GitHubEvent = z.infer<typeof gitHubEventSchema>

/** A time as GitHub writes it: `2026-12-26T15:00:00Z`. */
const gitHubTime = (at: number) =>
  new Date(at).toISOString().replace(/\.\d+Z$/, "Z")

/**
 * The key of an event (spec 5.4). It holds only facts of GitHub, so two
 * reads of one event, and a later source, give the same key.
 */
export function gitHubEventKey(
  event: Pick<
    GitHubEvent,
    "event" | "repository" | "at" | "number" | "branch" | "head" | "label"
  >,
): string {
  const start = `github:${event.event}:${event.repository.toLowerCase()}`
  switch (event.event) {
    case "pull_request.opened":
    case "issue.opened":
      return `${start}#${event.number}`
    case "label.added":
      return `${start}#${event.number}:${event.label?.trim().toLowerCase()}:${gitHubTime(event.at)}`
    case "check.failed":
      return `${start}:${event.branch ?? `#${event.number}`}:${event.head}`
  }
}

/** An event in words: "#431 opened by octocat". */
export function gitHubEventWords(event: GitHubEvent): string {
  const login = cleanGitHubText(event.login ?? "")
  const by = login === "" ? "" : ` by ${login}`
  switch (event.event) {
    case "pull_request.opened":
    case "issue.opened":
      return `#${event.number} opened${by}`
    case "label.added":
      return `#${event.number} labeled ${cleanGitHubText(event.label ?? "")}${by}`
    case "check.failed": {
      const on = event.branch ?? `#${event.number}`
      return `Check failed on ${cleanGitHubText(on)} at ${event.head?.slice(0, 7)}`
    }
  }
}

/** The most names in the words of several events. */
const NAMED_EVENTS = 3

/**
 * Several events of one trigger in words, oldest first: "3 events: #428, #429
 * and #430 opened". One event has the words of `gitHubEventWords`.
 */
export function gitHubEventsWords(events: readonly GitHubEvent[]): string {
  const [first] = events
  if (first === undefined) return ""
  if (events.length === 1) return gitHubEventWords(first)
  const names = events.map(({ event, number, branch, head }) =>
    event === "check.failed"
      ? `${cleanGitHubText(branch ?? `#${number}`)} at ${head?.slice(0, 7)}`
      : `#${number}`,
  )
  const more = names.length - NAMED_EVENTS
  const parts =
    more > 0 ? [...names.slice(0, NAMED_EVENTS), `${more} more`] : names
  const list = `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
  const count = `${events.length} events:`
  switch (first.event) {
    case "pull_request.opened":
    case "issue.opened":
      return `${count} ${list} opened`
    case "label.added":
      return `${count} ${list} labeled ${cleanGitHubText(first.label ?? "")}`
    case "check.failed":
      return `${count} checks failed on ${list}`
  }
}

// --- The report --------------------------------------------------------------

/** The most events in one report. The runner sends the rest in the next. */
export const GITHUB_REPORT_EVENTS_MAX = 100

/** The state of the `gh` sign-in of the runner. `limited`: it reads slowly. */
export const gitHubReadStateSchema = z.enum([
  "ok",
  "signed_out",
  "missing",
  "limited",
])
export type GitHubReadState = z.infer<typeof gitHubReadStateSchema>

/** `partial`: only the 50 open pull requests that changed last are read. */
export const gitHubRepositoryStateSchema = z.enum([
  "ok",
  "no_access",
  "partial",
])
export type GitHubRepositoryState = z.infer<typeof gitHubRepositoryStateSchema>

/** The body of `POST /v1/automations/events`, from a runner. */
export const gitHubReportSchema = z.looseObject({
  /** The time of the read, in ms. */
  readAt: time,
  github: gitHubReadStateSchema,
  /** Each repository that the runner reads, by its name in lowercase. */
  repositories: z.record(repository, gitHubRepositoryStateSchema),
  events: z
    .array(gitHubEventSchema)
    .max(
      GITHUB_REPORT_EVENTS_MAX,
      `A report has at most ${GITHUB_REPORT_EVENTS_MAX} events.`,
    ),
})
export type GitHubReport = z.infer<typeof gitHubReportSchema>

/** The answer: each key that the service read, also one that nobody wanted. */
export const gitHubReportAnswerSchema = z.looseObject({
  taken: z.array(z.string()),
})
export type GitHubReportAnswer = z.infer<typeof gitHubReportAnswerSchema>
