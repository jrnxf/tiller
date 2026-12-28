// The reads of GitHub, as the automations need them and show them (event
// triggers spec 5.11 and 5.13): what the loop of runner/events/ reads, how
// its reads go, and the news that they stopped.
import {
  gitHubTriggerList,
  RUNNER_FEATURES,
  type EventTrigger,
  type GitHubReadState,
  type GitHubRepositoryState,
  type GitHubTriggers,
} from "@jrnxf/tiller/chat/protocol"

import {
  eventTroubleOf,
  gitHubPush,
  type EventTrouble,
} from "../../shared/automations/github-states"

import type { AutomationRecord } from "../../shared/automations/record"
import type { ClockStore, Work } from "./work"

/** How a read went. */
export type GitHubRead = {
  github: GitHubReadState
  /** The name of this machine, for the words of the push. */
  machine: string
  /** The repository of the read. Null: only the sign-in was checked. */
  repository: { name: string; state: GitHubRepositoryState; at: Date } | null
}

/** The states of the sign-in that only the owner can end. */
const NO_SIGN_IN: ReadonlySet<GitHubReadState> = new Set([
  "signed_out",
  "missing",
])

type OnEvents = AutomationRecord & { trigger: EventTrigger }

const activeOnes = (store: Pick<ClockStore, "automations">): OnEvents[] =>
  store.automations
    .onEvents()
    .flatMap((one) =>
      one.trigger.kind === "event" ? [{ ...one, trigger: one.trigger }] : [],
    )

export const wantedReads = (
  store: Pick<ClockStore, "automations">,
): GitHubTriggers[] =>
  gitHubTriggerList(activeOnes(store).map(({ trigger }) => trigger))

/** What an automation shows of its reads. */
export function gitHubOf(
  { eventReads }: Pick<ClockStore, "eventReads">,
  record: AutomationRecord,
): { eventTrouble: EventTrouble | null; eventReadAt: number | null } {
  const { trigger } = record
  if (trigger.kind !== "event") return { eventTrouble: null, eventReadAt: null }
  const { repository } = trigger.filter
  const signIn = eventReads.signIn()
  const read = eventReads.get(repository)
  return {
    eventTrouble: eventTroubleOf(record, {
      // This runner reads GitHub itself, and it answers now.
      features: [RUNNER_FEATURES.triggersGithub],
      open: true,
      github:
        signIn === null
          ? undefined
          : {
              state: signIn.state,
              repositories: new Map(read === null ? [] : [[repository, read]]),
            },
    }),
    eventReadAt: read?.readAt.getTime() ?? null,
  }
}

/**
 * Keeps how a read went, and tells the owner once of a state that only the
 * owner can end. An automation that is newer than that news has heard nothing
 * yet, so the owner hears of it again.
 */
export function takeRead(
  work: Work,
  { github, machine, repository }: GitHubRead,
): void {
  const { store, now, changed, news } = work
  const { eventReads } = store
  const active = activeOnes(store)

  /** The time of the news of a state: an old one, or now with a new one. */
  function toldOf(
    before: Date | null | undefined,
    about: readonly OnEvents[],
    claim: { signIn: boolean; repositories: string[] },
  ): Date | null {
    const told = before ?? null
    const isHeard =
      told !== null &&
      about.every(({ createdAt, eventsSince }) => {
        return (eventsSince ?? createdAt) <= told
      })
    // With no automation to tell of, the news waits for one.
    if (isHeard || about.length === 0) return told
    const automations = about.map(({ id }) => id)
    news.push({
      kind: "reads_stopped",
      automations,
      push: gitHubPush({ ...claim, automations }, machine),
    })
    return now
  }

  const signIn = eventReads.signIn()
  eventReads.setSignIn({
    state: github,
    toldAt: NO_SIGN_IN.has(github)
      ? toldOf(signIn?.toldAt, active, { signIn: true, repositories: [] })
      : null,
  })
  if (signIn?.state !== github) changed.push(...active.map(({ id }) => id))

  if (repository === null) return
  const { name, state, at } = repository
  const about = active.filter(({ trigger }) => {
    return trigger.filter.repository === name
  })
  const read = eventReads.get(name)
  eventReads.set({
    repository: name,
    state,
    readAt: at,
    toldAt:
      state === "no_access"
        ? toldOf(read?.toldAt, about, { signIn: false, repositories: [name] })
        : null,
  })
  if (read?.state !== state) changed.push(...about.map(({ id }) => id))
}
