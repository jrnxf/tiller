import { cronProblem, isTimeZone } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { agentIdPattern } from "../config-values"
import { repositoryPattern } from "../repo/name"

import type { Json } from "@jrnxf/tiller/chat/protocol"

export type ScheduleOptions = {
  // Five fields: minute, hour, day of month, month, day of week.
  cron: string
  // An IANA time zone, for example "Europe/Berlin".
  timeZone: string
  // How long after a missed slot a run may still start, like "30m", "12h", "2d".
  catchUp: string
}

export type ScheduleTrigger = Readonly<{
  kind: "schedule"
  cron: string
  timeZone: string
  catchUp: string
  catchUpMs: number
}>

// `Symbol.for`, so two copies of this module agree. No parsed JSON has a symbol
// key, so a run input can never look like a grouped input.
const groupedMark: unique symbol = Symbol.for("@jrnxf/tiller.groupedInput")

/** A run input with a group key. `withGroupKey` makes one. */
export type GroupedInput = Readonly<{
  [groupedMark]: true
  input: Json
  groupKey: string
  /**
   * The issue that the pull request of the run closes. Only the issue label
   * trigger sets it (M4 6.13), so no tool and no model can choose it.
   */
  issue?: number
  /**
   * The repository of the run (M4 6.15). Only the issue label trigger sets
   * it, from the issue of the event.
   */
  repository?: string
  /** What the run is about, for the thread list. `withGroupKey` sets it. */
  subject?: RunSubject
}>

/**
 * What a webhook run is about: a repository, and its branch or pull request
 * when the event names one. The thread list shows it in place of a
 * workspace. It is a label only: the run gets no repository from it.
 */
export type RunSubject = Readonly<{
  /** As `owner/name`. */
  repository: string
  branch?: string
  pullRequest?: number
}>

const maxBranchLength = 255

const maxGroupKeyLength = 500

/**
 * For `select`: the input of a run, with a group key. Two runs of one agent with
 * the same key never run at one time: the later one waits in the queue until the
 * earlier one ends. The key holds 1 to 500 characters, for example
 * `acme/shop:main`. The subject names the repository, and the branch or the
 * pull request, of the event, so the thread list can show them.
 */
export function withGroupKey(
  input: Exclude<Json, null>,
  groupKey: string,
  options: { subject?: RunSubject } = {},
): GroupedInput {
  if (
    groupKey === "" ||
    groupKey.length > maxGroupKeyLength ||
    // A text column of Postgres takes no NUL.
    groupKey.includes("\0")
  ) {
    throw new Error(
      `A group key must hold 1 to ${maxGroupKeyLength} characters and no NUL.`,
    )
  }
  const { subject } = options
  if (subject !== undefined) checkSubject(subject)
  return Object.freeze({
    [groupedMark]: true as const,
    input,
    groupKey,
    ...(subject === undefined
      ? {}
      : { subject: Object.freeze({ ...subject }) }),
  })
}

function checkSubject(subject: RunSubject): void {
  if (!repositoryPattern.test(subject.repository)) {
    throw new Error("The repository of a subject must be owner/name.")
  }
  const { branch, pullRequest } = subject
  if (
    branch !== undefined &&
    (branch === "" ||
      branch.length > maxBranchLength ||
      // A text column of Postgres takes no NUL.
      branch.includes("\0"))
  ) {
    throw new Error(
      `The branch of a subject must hold 1 to ${maxBranchLength} characters and no NUL.`,
    )
  }
  if (
    pullRequest !== undefined &&
    (!Number.isSafeInteger(pullRequest) || pullRequest < 1)
  ) {
    throw new Error("The pull request of a subject must be a whole number.")
  }
}

export function isGroupedInput(value: unknown): value is GroupedInput {
  return typeof value === "object" && value !== null && groupedMark in value
}

/**
 * Picks the events that start a run, and makes the input of the run. It is a
 * pure function with no I/O. `body` is the body as sent, after it passed the
 * schema. Null means: no run, and nothing is stored for this delivery. A run
 * with a group key comes from `withGroupKey`.
 */
export type WebhookSelect = (delivery: {
  // The value of the event header, or null without one.
  event: string | null
  body: unknown
  receivedAt: Date
  /** `GITHUB_OWNER_LOGIN`, or null when it is not set. */
  ownerLogin?: string | null
}) => Json | GroupedInput

export type WebhookOptions = {
  /**
   * The name of a webhook that more than one agent reads, such as "github"
   * for the one webhook of a GitHub App. Its route is /hooks/<source>, and
   * its secret is WEBHOOK_SECRET_<SOURCE>. Each delivery goes to the `select`
   * of every agent of the source. Without it, the route and the secret are
   * those of the agent id.
   */
  source?: string
  // Checks the body before a run starts (spec 12: input from outside).
  input?: z.ZodType
  signatureHeader?: string
  deliveryIdHeader?: string
  // The header that holds the name of the event, for `select` and the run.
  eventHeader?: string
  select?: WebhookSelect
}

export type WebhookTrigger = Readonly<{
  kind: "webhook"
  source?: string
  input?: z.ZodType
  signatureHeader: string
  deliveryIdHeader: string
  eventHeader?: string
  select?: WebhookSelect
  /** Set when `issueLabel` made the trigger. */
  issueLabel?: Readonly<IssueLabelOptions>
}>

/**
 * A label on an issue starts a run (M4 6.13). Only a label that
 * `GITHUB_OWNER_LOGIN` adds counts.
 */
export type IssueLabelOptions = {
  /** The name of the label, such as "ready-for-builder". Case does not count. */
  label: string
  /**
   * The repository of the issues, as "owner/name". With none, a label on an
   * issue of any repository where the App is installed starts a run on that
   * repository (M4 6.15). An agent with a fixed repository takes only that
   * one.
   */
  repository?: string
}

/**
 * The input of a run that an issue label starts: the text, the group key,
 * the issue that its pull request closes, and the repository of the issue.
 */
export type IssueLabelInput = GroupedInput & {
  issue: number
  repository: string
}

export type ManualInput = { label: string; required: boolean }

export type ManualTrigger = Readonly<{
  kind: "manual"
  input?: ManualInput
}>

/**
 * The repositories whose approved ticket lists start runs of the agent
 * (ticket loop spec 5.5). The service refuses a list for any other repository.
 * With none, the trigger covers each repository of the GitHub App (model pick
 * spec 8). A trigger that names a repository wins over one with none.
 */
export type TicketsOptions = {
  /**
   * The ready label of the agent, such as "ready-for-builder" (ticket loop
   * spec 5.2). A ticket runs only when `GITHUB_OWNER_LOGIN` added it. Case
   * does not count. An agent can use the same name in `issueLabel`: that
   * trigger skips a spec and a ticket, so one label never starts two runs.
   */
  label: string
  /** Each one as "owner/name". */
  repositories?: readonly string[]
  /**
   * The repositories where `pr.open` of a ticket run opens the pull request
   * with no approval card, each as "owner/name" (ticket loop spec 5.5). The
   * owner names a repository here only after a check of its workflows. The
   * merge stays with the owner. A run that is not a ticket run, and a ticket
   * run on any other repository, still ask.
   */
  openPullRequestsWithoutCard?: readonly string[]
}

export type TicketsTrigger = Readonly<{
  kind: "tickets"
  /** The ready label, as written. */
  label: string
  /** Null: each repository of the GitHub App (model pick spec 8). */
  repositories: readonly string[] | null
  /** Empty: each ticket run asks before it opens a pull request. */
  openPullRequestsWithoutCard: readonly string[]
}>

export type ReminderOptions = {
  /**
   * Checks the input of a wake: when the reminder is set, and again when it
   * fires. With none, a wake takes no input.
   */
  input?: z.ZodType
}

/**
 * The agent takes wakes of reminders (reminders spec 4.2): at the set time a
 * fresh run starts, with the input and the note of the reminder.
 */
export type ReminderTrigger = Readonly<{
  kind: "reminder"
  input?: z.ZodType
}>

export type FindingOptions = {
  /** One kind of finding, or a list of kinds, such as "flake". */
  kind: string | readonly string[]
  /** The count at which a run starts: a whole number from 1 to 100. */
  atCount: number
  /**
   * Each one as "owner/name". With none, a finding of any repository counts,
   * and a finding with no repository counts too.
   */
  repositories?: readonly string[]
}

/**
 * A finding that repeats starts a run (findings spec 5.6): a report makes
 * the count of an `open` finding reach `atCount`, and this agent has no
 * trigger run of the finding since it last became `open`.
 */
export type FindingTrigger = Readonly<{
  kind: "finding"
  kinds: readonly string[]
  atCount: number
  /** Null: each repository, and no repository. */
  repositories: readonly string[] | null
}>

export type Trigger =
  | ScheduleTrigger
  | WebhookTrigger
  | ManualTrigger
  | TicketsTrigger
  | ReminderTrigger
  | FindingTrigger

const durationUnits: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
}

export function parseDuration(text: string): number | null {
  const match = /^([1-9][0-9]*)([mhd])$/.exec(text)
  if (!match) return null
  return Number(match[1]) * (durationUnits[match[2] ?? ""] ?? 0)
}

function invalid(builder: string, field: string, reason: string): Error {
  return new Error(`Invalid ${builder} trigger, field ${field}: ${reason}`)
}

export function schedule(options: ScheduleOptions): ScheduleTrigger {
  const problem = cronProblem(options.cron)
  if (problem) throw invalid("schedule", "cron", problem)
  if (!isTimeZone(options.timeZone)) {
    throw invalid(
      "schedule",
      "timeZone",
      `"${options.timeZone}" is not an IANA time zone`,
    )
  }
  const catchUpMs = parseDuration(options.catchUp)
  if (catchUpMs === null) {
    throw invalid(
      "schedule",
      "catchUp",
      `"${options.catchUp}" must be a positive number and m, h or d, like "30m"`,
    )
  }
  return Object.freeze({
    kind: "schedule",
    cron: options.cron.trim().split(/\s+/).join(" "),
    timeZone: options.timeZone,
    catchUp: options.catchUp,
    catchUpMs,
  })
}

// The secret is config.webhookSecrets[source ?? agent.id], from
// WEBHOOK_SECRET_<SOURCE> or WEBHOOK_SECRET_<AGENT_ID>.
export function webhook(options: WebhookOptions = {}): WebhookTrigger {
  if (options.source !== undefined && !agentIdPattern.test(options.source)) {
    throw invalid(
      "webhook",
      "source",
      `"${options.source}" must be kebab-case, as an agent id`,
    )
  }
  const signatureHeader = options.signatureHeader ?? "x-signature-256"
  const deliveryIdHeader = options.deliveryIdHeader ?? "x-delivery-id"
  return Object.freeze({
    kind: "webhook",
    source: options.source,
    input: options.input,
    signatureHeader: signatureHeader.toLowerCase(),
    deliveryIdHeader: deliveryIdHeader.toLowerCase(),
    eventHeader: options.eventHeader?.toLowerCase(),
    select: options.select,
  })
}

export function manual(options: { input?: ManualInput } = {}): ManualTrigger {
  if (options.input && options.input.label.trim() === "") {
    throw invalid("manual", "input.label", "it must not be empty")
  }
  return Object.freeze({ kind: "manual", input: options.input })
}

export function reminder(options: ReminderOptions = {}): ReminderTrigger {
  if (options.input !== undefined && !(options.input instanceof z.ZodType)) {
    throw invalid("reminder", "input", "it must be a zod schema")
  }
  return Object.freeze({ kind: "reminder", input: options.input })
}

// The kind of a finding: platform/findings/check.ts and 0070_findings.sql
// hold the same rule.
const findingKindPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/
const maxFindingKindLength = 40
const maxFindingAtCount = 100

export function finding(options: FindingOptions): FindingTrigger {
  const kinds: unknown[] =
    typeof options?.kind === "string"
      ? [options.kind]
      : Array.isArray(options?.kind)
        ? [...(options.kind as unknown[])]
        : []
  if (kinds.length === 0) {
    throw invalid(
      "finding",
      "kind",
      'it needs one kind or a list of kinds, such as "flake"',
    )
  }
  for (const kind of kinds) {
    if (
      typeof kind !== "string" ||
      kind.length > maxFindingKindLength ||
      !findingKindPattern.test(kind)
    ) {
      throw invalid(
        "finding",
        "kind",
        `${JSON.stringify(kind)} must be kebab-case, 1 to ${maxFindingKindLength} characters`,
      )
    }
  }
  const { atCount } = options
  if (
    !Number.isInteger(atCount) ||
    atCount < 1 ||
    atCount > maxFindingAtCount
  ) {
    throw invalid(
      "finding",
      "atCount",
      `it must be a whole number from 1 to ${maxFindingAtCount}`,
    )
  }
  const { repositories } = options
  if (
    repositories !== undefined &&
    (!Array.isArray(repositories) || repositories.length === 0)
  ) {
    throw invalid(
      "finding",
      "repositories",
      "it needs at least one repository. Leave it out to cover each repository",
    )
  }
  for (const repository of repositories ?? []) {
    if (typeof repository !== "string" || !repositoryPattern.test(repository)) {
      throw invalid(
        "finding",
        "repositories",
        `${JSON.stringify(repository)} is not "owner/name"`,
      )
    }
  }
  return Object.freeze({
    kind: "finding",
    kinds: Object.freeze([...new Set(kinds as string[])]),
    atCount,
    repositories:
      repositories === undefined ? null : Object.freeze([...repositories]),
  })
}

/**
 * True when the trigger takes a finding of this kind and repository. GitHub
 * names are not case-sensitive.
 */
export function findingTriggerTakes(
  trigger: FindingTrigger,
  finding: { kind: string; repository: string | null },
): boolean {
  if (!trigger.kinds.includes(finding.kind)) return false
  if (trigger.repositories === null) return true
  const { repository } = finding
  return (
    repository !== null &&
    trigger.repositories.some((name) => sameName(name, repository))
  )
}

/** The reminder trigger of an agent, or undefined when it has none. */
export function reminderTriggerOf(
  triggers: readonly Trigger[],
): ReminderTrigger | undefined {
  return triggers.find(
    (trigger): trigger is ReminderTrigger => trigger.kind === "reminder",
  )
}

export function tickets(options: TicketsOptions): TicketsTrigger {
  const label = typeof options?.label === "string" ? options.label.trim() : ""
  if (label === "") {
    throw invalid(
      "tickets",
      "label",
      'it must not be empty. Name the ready label of the agent, such as "ready-for-builder"',
    )
  }
  const { repositories } = options
  if (
    repositories !== undefined &&
    (!Array.isArray(repositories) || repositories.length === 0)
  ) {
    throw invalid(
      "tickets",
      "repositories",
      "it needs at least one repository. Leave it out to cover each repository of the GitHub App",
    )
  }
  const named = repositoryKeys("repositories", repositories ?? [])
  const withoutCard = options.openPullRequestsWithoutCard ?? []
  if (!Array.isArray(withoutCard)) {
    throw invalid(
      "tickets",
      "openPullRequestsWithoutCard",
      'it must be a list of "owner/name"',
    )
  }
  // With no repositories, no list can check a cleared name, so a typo would
  // clear nothing in silence.
  if (repositories === undefined && withoutCard.length > 0) {
    throw invalid(
      "tickets",
      "openPullRequestsWithoutCard",
      "it needs repositories. Name each cleared repository in repositories too",
    )
  }
  const cleared = repositoryKeys("openPullRequestsWithoutCard", withoutCard)
  for (const [index, key] of cleared.entries()) {
    if (!named.includes(key)) {
      throw invalid(
        "tickets",
        "openPullRequestsWithoutCard",
        `${String(withoutCard[index])} is not in repositories, so no ticket run works on it`,
      )
    }
  }
  return Object.freeze({
    kind: "tickets",
    label,
    repositories:
      repositories === undefined ? null : Object.freeze([...repositories]),
    openPullRequestsWithoutCard: Object.freeze([...withoutCard]),
  })
}

// The lowercase names of a list of repositories. GitHub names are not
// case-sensitive, so a name that is there two times in any case fails.
function repositoryKeys(field: string, list: readonly unknown[]): string[] {
  const seen: string[] = []
  for (const repository of list) {
    if (typeof repository !== "string" || !repositoryPattern.test(repository)) {
      throw invalid(
        "tickets",
        field,
        `${JSON.stringify(repository)} is not "owner/name"`,
      )
    }
    const key = repository.toLowerCase()
    if (seen.includes(key)) {
      throw invalid("tickets", field, `${repository} is named twice`)
    }
    seen.push(key)
  }
  return seen
}

/**
 * True when a tickets trigger of the agent lets `pr.open` of a ticket run on
 * this repository open the pull request with no approval card.
 */
export function opensPullRequestWithoutCard(
  triggers: readonly Trigger[],
  repository: string,
): boolean {
  const key = repository.toLowerCase()
  return triggers.some(
    (trigger) =>
      trigger.kind === "tickets" &&
      trigger.openPullRequestsWithoutCard.some(
        (each) => each.toLowerCase() === key,
      ),
  )
}

// Only the fields that the issue label trigger reads. Every event of the
// GitHub App must pass, as other agents of the source read it too.
const issueEvent = z.looseObject({
  action: z.string().optional(),
  label: z.looseObject({ name: z.string() }).optional(),
  issue: z
    .looseObject({
      number: z.number().int().positive(),
      title: z.string(),
      body: z.string().nullable().optional(),
      state: z.string(),
      // Set on a sub-issue: a ticket of a spec.
      parent_issue_url: z.string().nullable().optional(),
      // A total above 0 marks a spec.
      sub_issues_summary: z
        .looseObject({ total: z.number().int().nonnegative() })
        .nullable()
        .optional(),
    })
    .optional(),
  repository: z.looseObject({ full_name: z.string() }).optional(),
  sender: z.looseObject({ login: z.string() }).optional(),
})

/**
 * The input of the run for a label event of the trigger, else null (M4 6.13).
 * The input is the text of the issue at the time of the label, in the shape
 * of the text of a manual start. The issue number goes with it for the
 * `Closes` line of the pull request.
 */
// GitHub names are not case-sensitive.
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * The repositories whose tickets the same agent takes with a tickets
 * trigger: "any" for a trigger with no repositories, else the names. Empty
 * when the agent has no tickets trigger.
 */
type TicketCover = "any" | readonly string[]

function coversRepository(cover: TicketCover, repository: string): boolean {
  return cover === "any" || cover.some((name) => sameName(name, repository))
}

/**
 * The shape of a labeled issue (ticket loop spec 5.2.1): `lone` with no
 * parent issue and no sub-issues, `spec` with sub-issues, `ticket` with a
 * parent issue.
 */
export type IssueShape = "lone" | "spec" | "ticket"

/**
 * A label event that the trigger takes, with the shape of the issue at the
 * time of the label.
 */
export type IssueLabelEvent = {
  input: IssueLabelInput
  shape: IssueShape
}

/**
 * The owner's label event of the trigger on an open issue, else null, with
 * the shape of the issue. The webhook steps read the shape, to propose a
 * labeled spec (spec 5.1.1).
 */
export function readIssueLabelEvent(
  options: Readonly<IssueLabelOptions>,
  delivery: Parameters<WebhookSelect>[0],
): IssueLabelEvent | null {
  const { event, body, ownerLogin } = delivery
  // Without the owner login no label counts, so a stranger's label never
  // starts a run.
  if (event !== "issues" || !ownerLogin) return null
  const parsed = issueEvent.safeParse(body)
  if (!parsed.success) return null
  const { action, label, issue, repository, sender } = parsed.data
  if (action !== "labeled" || !label || !issue || !repository || !sender) {
    return null
  }
  if (!sameName(label.name, options.label)) return null
  if (!repositoryPattern.test(repository.full_name)) return null
  if (
    options.repository !== undefined &&
    !sameName(repository.full_name, options.repository)
  ) {
    return null
  }
  // GitHub lets anyone with triage access add a label, so the login, not
  // the label, is the guard (M4 6.13, 6.15).
  if (!sameName(sender.login, ownerLogin)) return null
  if (issue.state !== "open") return null
  const shape: IssueShape = issue.parent_issue_url
    ? "ticket"
    : (issue.sub_issues_summary?.total ?? 0) > 0
      ? "spec"
      : "lone"
  const text = [issue.title.trim(), issue.body?.trim() ?? ""]
    .filter((part) => part !== "")
    .join("\n\n")
  const grouped = withGroupKey(
    text,
    `issue:${repository.full_name.toLowerCase()}#${issue.number}`,
  )
  return {
    input: Object.freeze({
      ...grouped,
      issue: issue.number,
      repository: repository.full_name,
    }),
    shape,
  }
}

function selectIssueLabel(
  options: Readonly<IssueLabelOptions>,
  tickets: TicketCover,
  delivery: Parameters<WebhookSelect>[0],
): IssueLabelInput | null {
  const read = readIssueLabelEvent(options, delivery)
  if (read === null) return null
  // The shape of the issue says how the label works (ticket loop spec
  // 5.2.1): on a lone issue it starts one run here. On a spec (it has
  // sub-issues) or a ticket (it has a parent) the ticket loop of the same
  // agent owns it, so the same label of its tickets trigger never starts a
  // second run. An agent with no tickets trigger for the repository keeps
  // the run, as nothing else would take the issue.
  if (
    read.shape !== "lone" &&
    coversRepository(tickets, read.input.repository)
  ) {
    return null
  }
  return read.input
}

/**
 * A label on an open issue starts a run, with the title and the body of the
 * issue as its input (M4 6.13). When the same agent has a tickets trigger
 * for the repository, an issue with a parent issue or with sub-issues starts
 * no run: the ticket loop owns it (`defineAgent` passes the tickets
 * triggers in). The trigger reads the shared webhook of the GitHub App
 * (source "github"), so its secret is WEBHOOK_SECRET_GITHUB. Only a label
 * from `GITHUB_OWNER_LOGIN` counts. With `repository`, only a label on an
 * issue of that repository counts. The run works on the repository of the
 * issue, and its pull request closes the issue.
 */
export function issueLabel(options: IssueLabelOptions): WebhookTrigger {
  return issueLabelFor(options, [])
}

function issueLabelFor(
  options: IssueLabelOptions,
  tickets: TicketCover,
): WebhookTrigger {
  const label = typeof options.label === "string" ? options.label.trim() : ""
  if (label === "") throw invalid("issueLabel", "label", "it must not be empty")
  const { repository } = options
  if (
    repository !== undefined &&
    (typeof repository !== "string" || !repositoryPattern.test(repository))
  ) {
    throw invalid(
      "issueLabel",
      "repository",
      `${JSON.stringify(repository)} is not "owner/name"`,
    )
  }
  const resolved = Object.freeze(
    repository === undefined ? { label } : { label, repository },
  )
  return Object.freeze({
    ...webhook({
      source: "github",
      signatureHeader: "x-hub-signature-256",
      deliveryIdHeader: "x-github-delivery",
      eventHeader: "x-github-event",
      select: (delivery) => selectIssueLabel(resolved, tickets, delivery),
    }),
    issueLabel: resolved,
  })
}

/**
 * The trigger as its agent reads it. An issue label trigger that names no
 * repository takes only the fixed repository of the agent, if it has one
 * (M4 6.15). It also learns the tickets triggers of the agent, so it leaves
 * a spec or a ticket of those repositories to the ticket loop (ticket loop
 * spec 5.2.1). Every other trigger stays as it is.
 */
export function fixIssueLabel(
  trigger: Trigger,
  agent: { repository: string | undefined; triggers: readonly Trigger[] },
): Trigger {
  if (trigger.kind !== "webhook" || trigger.issueLabel === undefined) {
    return trigger
  }
  const { label } = trigger.issueLabel
  const repository = trigger.issueLabel.repository ?? agent.repository
  const tickets: TicketCover = ticketsAnyRepository(agent.triggers)
    ? "any"
    : ticketRepositories(agent.triggers)
  return issueLabelFor(
    repository === undefined ? { label } : { label, repository },
    tickets,
  )
}

/** The issue label triggers of an agent. */
export function issueLabelTriggers(
  triggers: readonly Trigger[],
): Readonly<IssueLabelOptions>[] {
  return triggers.flatMap((trigger) =>
    trigger.kind === "webhook" && trigger.issueLabel !== undefined
      ? [trigger.issueLabel]
      : [],
  )
}

/** The repositories of the tickets triggers of an agent, as written. */
export function ticketRepositories(triggers: readonly Trigger[]): string[] {
  return triggers.flatMap((trigger) =>
    trigger.kind === "tickets" ? [...(trigger.repositories ?? [])] : [],
  )
}

/** True when the agent has a tickets trigger, with or without repositories. */
export function hasTicketsTrigger(triggers: readonly Trigger[]): boolean {
  return triggers.some((trigger) => trigger.kind === "tickets")
}

/**
 * True when a tickets trigger of the agent names no repository, so it covers
 * each repository of the GitHub App (model pick spec 8).
 */
export function ticketsAnyRepository(triggers: readonly Trigger[]): boolean {
  return triggers.some(
    (trigger) => trigger.kind === "tickets" && trigger.repositories === null,
  )
}
