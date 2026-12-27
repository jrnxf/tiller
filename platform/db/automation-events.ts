// The queries of GitHub events for automations (event triggers spec 5.7 and
// 5.11): the claim of an event for an automation, and what a runner said of
// its reads.

import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm"

import { toRecord, type AutomationRecord } from "./automations"
import { run, type Db, type Orm } from "./pool"
import {
  automationEvents,
  automations,
  runnerGithub,
  runnerGithubRepositories,
} from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type {
  GitHubEvent,
  GitHubReadState,
  GitHubReport,
  GitHubRepositoryState,
} from "@jrnxf/tiller/chat/protocol"

/** Who reports events. A later source on the host adds its own name. */
export type EventSource = "runner"

/** The active automations of a runner that an event starts. */
export async function listEventAutomations(
  db: Pick<Db, "orm">,
  runner: string,
): Promise<AutomationRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.runner, runner),
          eq(automations.state, "active"),
          isNull(automations.deletedAt),
          eq(sql`${automations.trigger}->>'kind'`, "event"),
        ),
      )
      .orderBy(automations.createdAt, automations.id),
  )
  return rows.map(toRecord)
}

/**
 * Claims events for an automation, and gives the count of the new ones. An
 * event that the automation took before stays as it is, whatever its state.
 */
export async function claimEventsIn(
  tx: Orm,
  automationId: string,
  {
    source,
    events,
    now,
  }: { source: EventSource; events: readonly GitHubEvent[]; now: Date },
): Promise<number> {
  if (events.length === 0) return 0
  const claimed = await run(
    tx
      .insert(automationEvents)
      .values(
        events.map((event) => ({
          automationId,
          key: event.key,
          event,
          // The clock of the runner can be ahead.
          at: new Date(Math.min(event.at, now.getTime())),
          reportedAt: now,
          source,
        })),
      )
      .onConflictDoNothing()
      .returning({ key: automationEvents.key }),
  )
  return claimed.length
}

/** An event that an automation took. */
export type TakenEvent = Pick<
  typeof automationEvents.$inferSelect,
  "key" | "event" | "at" | "reportedAt"
>

const taken = {
  key: automationEvents.key,
  event: automationEvents.event,
  at: automationEvents.at,
  reportedAt: automationEvents.reportedAt,
}

/** The events of an automation that wait, oldest first. */
export async function readWaitingEventsIn(
  tx: Orm,
  automationId: string,
): Promise<TakenEvent[]> {
  return run(
    tx
      .select(taken)
      .from(automationEvents)
      .where(
        and(
          eq(automationEvents.automationId, automationId),
          eq(automationEvents.state, "waits"),
        ),
      )
      .orderBy(automationEvents.at, automationEvents.key),
  )
}

/** The events of a row of the history, oldest first. */
export async function readRunEventsIn(
  tx: Orm,
  runId: string,
): Promise<TakenEvent[]> {
  return run(
    tx
      .select(taken)
      .from(automationEvents)
      .where(eq(automationEvents.run, runId))
      .orderBy(automationEvents.at, automationEvents.key),
  )
}

/** Puts events in a row of the history: they wait no more. */
export async function setEventsRunIn(
  tx: Orm,
  automationId: string,
  events: readonly TakenEvent[],
  to: { run: string; state: "sent" | "missed" | "skipped" },
): Promise<void> {
  if (events.length === 0) return
  const keys = events.map(({ key }) => key)
  await run(
    tx
      .update(automationEvents)
      .set(to)
      .where(
        and(
          eq(automationEvents.automationId, automationId),
          inArray(automationEvents.key, keys),
        ),
      ),
  )
}

/** What the reports of a runner say of its reads. */
export type RunnerGitHub = {
  state: GitHubReadState
  /** By the name in lowercase. */
  repositories: Map<string, { state: GitHubRepositoryState; readAt: Date }>
}

/** What each of these runners reported. One with no report has no entry. */
export async function readGitHubStates(
  db: Db,
  runners: readonly string[],
): Promise<Map<string, RunnerGitHub>> {
  if (runners.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({
        runner: runnerGithub.runner,
        github: runnerGithub.state,
        repository: runnerGithubRepositories.repository,
        state: runnerGithubRepositories.state,
        readAt: runnerGithubRepositories.readAt,
      })
      .from(runnerGithub)
      .leftJoin(
        runnerGithubRepositories,
        eq(runnerGithubRepositories.runner, runnerGithub.runner),
      )
      .where(inArray(runnerGithub.runner, [...runners])),
  )
  const states = new Map<string, RunnerGitHub>()
  for (const { runner, github, repository, state, readAt } of rows) {
    const entry = states.get(runner) ?? {
      state: github,
      repositories: new Map(),
    }
    states.set(runner, entry)
    if (repository === null || state === null || readAt === null) continue
    entry.repositories.set(repository, { state, readAt })
  }
  return states
}

/** The states of the sign-in that only the owner can end. */
const NO_SIGN_IN: readonly GitHubReadState[] = ["signed_out", "missing"]

/** A push that the caller must send now. No other report gets the same one. */
export type GitHubPushClaim = {
  /** The runner has no GitHub sign-in. `repositories` is then empty. */
  signIn: boolean
  /** The repositories that the sign-in cannot read. */
  repositories: string[]
  /** The ids of the active automations that it is about. */
  automations: string[]
}

/**
 * Stores the states of a report (spec 5.11). A repository that the report
 * does not name keeps its state and the time of its last read. A report that
 * comes after a newer one changes nothing.
 *
 * `changed` says whether a state differs from the one before. A new time of
 * the last read alone is no change.
 */
export async function storeGitHubStates(
  db: Db,
  runner: string,
  report: Pick<GitHubReport, "readAt" | "github" | "repositories">,
  now: Date,
): Promise<{ changed: boolean; push: GitHubPushClaim | null }> {
  // The clock of the runner can be ahead. A time to come would hold off each
  // later report.
  const readAt = new Date(Math.min(report.readAt, now.getTime()))
  const repositories = Object.entries(report.repositories)
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [before] = await run(
      tx
        .select({ state: runnerGithub.state, readAt: runnerGithub.readAt })
        .from(runnerGithub)
        .where(eq(runnerGithub.runner, runner))
        .for("update"),
    )
    // This row comes first: its lock keeps two reports of a runner apart.
    const [stored] = await run(
      tx
        .insert(runnerGithub)
        .values({ runner, state: report.github, readAt })
        .onConflictDoUpdate({
          target: runnerGithub.runner,
          set: {
            state: report.github,
            readAt,
            // `signed_out` and `missing` are one state for the owner.
            ...(NO_SIGN_IN.includes(report.github) ? {} : { pushed: false }),
          },
          setWhere: lte(runnerGithub.readAt, readAt),
        })
        .returning({ state: runnerGithub.state }),
    )
    let changed = stored !== undefined && stored.state !== before?.state
    /** The last report before this one, for each state that this one sets. */
    const last: LastReports = {
      signIn: stored === undefined ? undefined : before?.readAt,
      repositories: new Map(),
    }
    if (repositories.length > 0) {
      const old = await run(
        tx
          .select({
            repository: runnerGithubRepositories.repository,
            state: runnerGithubRepositories.state,
            readAt: runnerGithubRepositories.readAt,
          })
          .from(runnerGithubRepositories)
          .where(eq(runnerGithubRepositories.runner, runner)),
      )
      const olds = new Map(old.map((row) => [row.repository, row]))
      const rows = await run(
        tx
          .insert(runnerGithubRepositories)
          .values(
            repositories.map(([repository, state]) => ({
              runner,
              repository,
              state,
              readAt,
            })),
          )
          .onConflictDoUpdate({
            target: [
              runnerGithubRepositories.runner,
              runnerGithubRepositories.repository,
            ],
            set: {
              state: sql`excluded.state`,
              readAt,
              pushed: sql`${runnerGithubRepositories.pushed} and excluded.state = 'no_access'`,
            },
            setWhere: lte(runnerGithubRepositories.readAt, readAt),
          })
          .returning({
            repository: runnerGithubRepositories.repository,
            state: runnerGithubRepositories.state,
          }),
      )
      changed ||= rows.some(
        ({ repository, state }) => olds.get(repository)?.state !== state,
      )
      for (const { repository } of rows) {
        const readBefore = olds.get(repository)?.readAt
        if (readBefore) last.repositories.set(repository, readBefore)
      }
    }
    return { changed, push: await claimPushIn(tx, runner, last) }
  })
}

type LastReports = {
  signIn: Date | undefined
  repositories: Map<string, Date>
}

/**
 * Claims the push of the states that hold now and have none yet. The caller
 * holds the lock of the row of the runner. A state that no active automation
 * is about waits: a later report claims it, once an automation needs it. An
 * automation that is newer than the last report has heard nothing yet, so the
 * state counts as one with no push.
 */
async function claimPushIn(
  tx: Orm,
  runner: string,
  last: LastReports,
): Promise<GitHubPushClaim | null> {
  const active = (await listEventAutomations({ orm: tx }, runner)).flatMap(
    ({ id, trigger, createdAt, eventsSince }) =>
      trigger.kind === "event"
        ? [
            {
              id,
              repository: trigger.filter.repository,
              since: eventsSince ?? createdAt,
            },
          ]
        : [],
  )
  if (active.length === 0) return null
  const [github] = await run(
    tx
      .select({ state: runnerGithub.state, pushed: runnerGithub.pushed })
      .from(runnerGithub)
      .where(eq(runnerGithub.runner, runner)),
  )
  if (github === undefined) return null
  if (NO_SIGN_IN.includes(github.state)) {
    const { signIn } = last
    const isNew = signIn && active.some(({ since }) => since > signIn)
    if (github.pushed && !isNew) return null
    await run(
      tx
        .update(runnerGithub)
        .set({ pushed: true })
        .where(eq(runnerGithub.runner, runner)),
    )
    const automations = active.map(({ id }) => id)
    return { signIn: true, repositories: [], automations }
  }
  const unheard = active.flatMap(({ repository, since }) => {
    const readBefore = last.repositories.get(repository)
    return readBefore && since > readBefore ? [repository] : []
  })
  const claimed = await run(
    tx
      .update(runnerGithubRepositories)
      .set({ pushed: true })
      .where(
        and(
          eq(runnerGithubRepositories.runner, runner),
          eq(runnerGithubRepositories.state, "no_access"),
          or(
            eq(runnerGithubRepositories.pushed, false),
            inArray(runnerGithubRepositories.repository, unheard),
          ),
          inArray(runnerGithubRepositories.repository, [
            ...new Set(active.map(({ repository }) => repository)),
          ]),
        ),
      )
      .returning({ repository: runnerGithubRepositories.repository }),
  )
  if (claimed.length === 0) return null
  const repositories = claimed.map(({ repository }) => repository).toSorted()
  return {
    signIn: false,
    repositories,
    automations: active
      .filter(({ repository }) => repositories.includes(repository))
      .map(({ id }) => id),
  }
}
