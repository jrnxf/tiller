// The items of Home, from the threads of each machine. The groups and their
// order are the shared rules of the thread list. This file adds what only the
// phone shows: the line about a machine that does not answer, the "Show more"
// row, and the place of each item in one flat list.
import {
  clockTime,
  localDay,
  mergedPhoneGroups,
  RECONNECTING_AFTER_MS,
  repositoryLabel,
  searchThreads,
  seenSeqOf,
  shortDay,
  type ListThread,
  type OpenCard,
} from "@jrnxf/tiller/chat/client"
import { isSettled, plainLinks, plainTitle } from "@jrnxf/tiller/chat/protocol"

import { machineState, type MachineState } from "../machines/words"

import type { MachineFacts } from "../machines/store"
import type { MachineThreads } from "../machines/threads"
import type { WaitingThread } from "../machines/waiting"

export type HomeSection =
  | "needs-you"
  | "waiting"
  | "active"
  | "working"
  | "snoozed"
  | "settled"
  | "found"

export type HomeMachine = {
  key: string
  runner: string
  url: string
  name: string
  /** It does not answer, so its threads are old and take no command. */
  isOff: boolean
  /** It is off because it does not answer, and not for the owner to repair. */
  isAway: boolean
  /** Each machine is off. The line over the list says it for all cards. */
  isEachOff: boolean
  /** The words for a machine that is off. */
  offWords: string
  /** When its threads were last in step. Only for one that is off. */
  heardAt: number | null
}

export type ThreadItem = {
  kind: "card" | "row"
  /** Two machines can have the same thread id, so the key has both. */
  key: string
  section: HomeSection
  machine: HomeMachine
  thread: ListThread
  openCard: OpenCard | null
  seenSeq: number
  isLast: boolean
}

/** A new thread that waits on this phone for its machine. */
export type WaitingItem = {
  kind: "waiting"
  key: string
  machine: HomeMachine
  thread: string
  title: string
  /** Its repository, or null with no project. */
  place: string | null
  state: string
  isRefused: boolean
}

export type HomeItem =
  | { kind: "banner"; key: string; text: string }
  | {
      kind: "label"
      key: string
      section: HomeSection
      label: string
      count: number
    }
  | ThreadItem
  | WaitingItem
  | { kind: "more"; key: string; left: number }
  | {
      kind: "none"
      key: string
      title: string
      text: string
      /** A search found nothing. */
      isSearch: boolean
    }
  | { kind: "skeleton"; key: string }

/** How many settled threads show at first, and how many one press adds. */
export const SETTLED_FIRST = 10
export const SETTLED_STEP = 25

const offWords = (name: string, state: MachineState): string => {
  switch (state) {
    case "signed-out":
      return `${name} does not know this phone.`
    case "replaced":
      return `Another machine has the address of ${name}.`
    case "update-app":
      return `Update the app to follow ${name}.`
    case "update-runner":
      return `Update tiller on ${name}.`
    default:
      return `${name} does not answer.`
  }
}

/** "Studio", "Studio and Mini", "Studio, Mini and Loft". */
const namesOf = (machines: readonly HomeMachine[]) => {
  const names = machines.map(({ name }) => name)
  const last = names.pop() ?? ""
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`
}

/** `heardAt`: when its threads were last in step (`readAt`), or null. */
export function homeMachine(
  machine: MachineFacts,
  source: MachineThreads["source"],
  heardAt: number | null,
  now: number,
): HomeMachine {
  const state = machineState(machine, source)
  // A cut of a few seconds is no news, and the buttons stay.
  const isAway =
    state === "away" &&
    (source === undefined ||
      source.downSince === null ||
      !source.loaded ||
      now - source.downSince >= RECONNECTING_AFTER_MS)
  const isOff =
    isAway ||
    (state !== "away" && state !== "connected" && state !== "connecting")
  return {
    key: machine.key,
    runner: machine.runner,
    url: machine.url,
    name: machine.name,
    isOff,
    isAway: isOff && state === "away",
    isEachOff: false,
    offWords: offWords(machine.name, state),
    heardAt: isOff ? heardAt : null,
  }
}

/** The time of a saved copy. One of another day names the day too. */
export function copyTime(at: number, now: number): string {
  const day = new Date(at)
  const today = new Date(now)
  return localDay(day) === localDay(today)
    ? clockTime(day)
    : `${shortDay(day, today)}, ${clockTime(day)}`
}

/** What the owner reads while a machine is off. */
export const copyText = (at: number | null, whose: string, now: number) =>
  at === null ? "" : ` You read ${whose} saved copy of ${copyTime(at, now)}.`

/** The line over the list, or null while each machine answers. */
export function bannerText(
  machines: readonly HomeMachine[],
  now: number,
): string | null {
  const off = machines.filter(({ isOff }) => isOff)
  const [first] = off
  if (first === undefined) return null
  // An update, or a new pairing, is for the owner to do, so each line stays.
  if (off.length > 1 && off.some(({ isAway }) => !isAway)) {
    return off.map((one) => one.offWords).join(" ")
  }
  if (off.length === machines.length && first.isAway) {
    const times = off.flatMap(({ heardAt }) => heardAt ?? [])
    const oldest = times.length === off.length ? Math.min(...times) : null
    return `No connection.${copyText(oldest, "the", now)}`
  }
  if (off.length === 1) {
    return `${first.offWords}${copyText(first.heardAt, "its", now)}`
  }
  return `${namesOf(off)} do not answer.`
}

/** A thread that goes to Snoozed or Settled leaves one row and gets another,
 * so its row does not fly across the list. */
const itemKey = (
  kind: "card" | "row",
  section: HomeSection,
  machine: string,
  id: string,
) =>
  `${section === "snoozed" || section === "settled" ? section : kind}:${machine}:${id}`

const SECTIONS = [
  ["working", "Working"],
  ["snoozed", "Snoozed"],
  ["settled", "Settled"],
] as const

const label = (
  section: HomeSection,
  words: string,
  count: number,
): HomeItem => ({
  kind: "label",
  key: `label:${section}`,
  section,
  label: words,
  count,
})

/** A thread that its list names is no thread that waits. */
function waitingItems(
  waiting: readonly WaitingThread[],
  machineOf: ReadonlyMap<string, HomeMachine>,
  listOf: ReadonlyMap<string, MachineThreads["threads"]>,
): WaitingItem[] {
  return waiting.flatMap(({ machine: { key }, row, command }) => {
    const machine = machineOf.get(key)
    const { thread, message, place } = command
    if (machine === undefined) return []
    if (listOf.get(key)?.all.some(({ summary }) => summary.id === thread))
      return []
    const isRefused = row.state === "refused"
    return {
      kind: "waiting",
      key: `waiting:${key}:${thread}`,
      machine,
      thread,
      title: firstLineOf(message.text),
      place: repositoryLabel(place),
      state: isRefused
        ? "Did not start"
        : row.starts > 0
          ? "No answer yet"
          : "Not started",
      isRefused,
    }
  })
}

/** The title of a thread that has only its first message. */
export const firstLineOf = (text: string): string =>
  plainTitle(plainLinks(text).trim().split("\n")[0]) ?? "New thread"

export function homeItems({
  machines,
  lists,
  waiting,
  now,
  query,
  settledShown,
}: {
  machines: readonly HomeMachine[]
  lists: readonly MachineThreads[]
  waiting: readonly WaitingThread[]
  now: number
  query: string
  settledShown: number
}): HomeItem[] {
  const isEachOff = machines.every(({ isOff }) => isOff)
  const machineOf = new Map(
    machines.map((machine) => [machine.key, { ...machine, isEachOff }]),
  )
  const shown = lists.filter(({ key }) => machineOf.has(key))
  const listOf = new Map(shown.map((list) => [list.key, list.threads]))

  function items(
    kind: "card" | "row",
    section: HomeSection,
    threads: readonly ListThread[],
  ): ThreadItem[] {
    return threads.flatMap((thread, at) => {
      // The one source of the list of a machine has the key of the machine.
      const machine = machineOf.get(thread.source)
      const list = listOf.get(thread.source)
      if (machine === undefined || list === undefined) return []
      const { id } = thread.summary
      return {
        kind,
        key: itemKey(kind, section, machine.key, id),
        section,
        machine,
        thread,
        openCard: list.openCards.get(id) ?? null,
        seenSeq: seenSeqOf(thread.summary, list.marks),
        isLast: at === threads.length - 1,
      }
    })
  }

  const groups = mergedPhoneGroups(
    shown.map(({ threads }) => threads),
    now,
  )

  if (query.trim() !== "") {
    const found = searchThreads(
      [
        ...groups.needsYou,
        ...groups.active,
        ...groups.working,
        ...groups.snoozed,
        ...groups.settled,
      ],
      query.trim(),
    )
    if (found.length > 0) {
      return [
        label("found", "Threads", found.length),
        ...items("row", "found", found),
      ]
    }
    // A machine that is off and gave no thread in this run.
    const unread = machines.filter(
      ({ key, isOff }) => isOff && (listOf.get(key)?.threads.length ?? 0) === 0,
    )
    const [one] = unread
    return [
      {
        kind: "none",
        key: "none",
        title: `No thread has “${query.trim()}”.`,
        text:
          one === undefined
            ? ""
            : unread.length === 1
              ? `${one.name} is not searched. ${one.offWords.replace(one.name, (_, at) => (at === 0 ? "It" : "it"))}`
              : `${namesOf(unread)} are not searched.`,
        isSearch: true,
      },
    ]
  }

  const all: HomeItem[] = []
  const banner = bannerText(machines, now)
  if (banner !== null) all.push({ kind: "banner", key: "banner", text: banner })
  const count = Object.values(groups).reduce(
    (sum, { length }) => sum + length,
    0,
  )
  const unmade = waitingItems(waiting, machineOf, listOf)
  const isStarting = shown.some(
    ({ key, isReady }) => !isReady && machineOf.get(key)?.isOff === false,
  )
  if ((count === 0 && unmade.length === 0) || isStarting) {
    const isWaiting =
      isStarting ||
      machines.some(({ key, isOff }) => {
        const source = shown.find((list) => list.key === key)?.source
        return (
          !isOff &&
          source?.loaded !== true &&
          source?.connection !== "retrying" &&
          source?.connection !== "refused"
        )
      })
    all.push(
      isWaiting
        ? { kind: "skeleton", key: "skeleton" }
        : {
            kind: "none",
            key: "none",
            // A machine that gave no list can have threads.
            title: machines.every(
              ({ key }) =>
                shown.find((list) => list.key === key)?.source?.loaded === true,
            )
              ? "No threads yet."
              : "No threads to show.",
            text: machines.some(({ isOff }) => !isOff)
              ? "Start one here, or on your Mac."
              : "",
            isSearch: false,
          },
    )
    return all
  }
  if (groups.needsYou.length > 0) {
    all.push(
      label("needs-you", "Needs you", groups.needsYou.length),
      ...items("card", "needs-you", groups.needsYou),
    )
  }
  if (unmade.length > 0) {
    all.push(label("waiting", "Waiting", unmade.length), ...unmade)
  }
  all.push(...items("row", "active", groups.active))
  for (const [section, words] of SECTIONS) {
    const threads = groups[section]
    if (threads.length === 0) continue
    all.push(label(section, words, threads.length))
    const first =
      section === "settled" ? threads.slice(0, settledShown) : threads
    all.push(...items("row", section, first))
    if (first.length < threads.length) {
      all.push({
        kind: "more",
        key: `more:${section}`,
        left: threads.length - first.length,
      })
    }
  }
  return all
}

const isSameMachine = (a: HomeMachine, b: HomeMachine) =>
  a === b ||
  (a.key === b.key &&
    a.name === b.name &&
    a.url === b.url &&
    a.isOff === b.isOff &&
    a.isAway === b.isAway &&
    a.isEachOff === b.isEachOff &&
    a.offWords === b.offWords &&
    a.heardAt === b.heardAt)

/** True when the item draws the same. A new snapshot makes each item again. */
export function isSameItem(a: HomeItem, b: HomeItem): boolean {
  if (a === b) return true
  if (a.key !== b.key || a.kind !== b.kind) return false
  if ("section" in a && "thread" in a && "section" in b && "thread" in b) {
    return (
      a.section === b.section &&
      a.thread.summary === b.thread.summary &&
      a.openCard === b.openCard &&
      a.seenSeq === b.seenSeq &&
      a.isLast === b.isLast &&
      isSameMachine(a.machine, b.machine)
    )
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** When a snoozed thread comes back: "6:00 PM", "tomorrow", "Jun 3". */
export function wakeText(until: number, now: number): string {
  const at = new Date(until)
  const today = new Date(now)
  if (localDay(at) === localDay(today)) return clockTime(at)
  const next = new Date(now)
  next.setDate(next.getDate() + 1)
  return localDay(at) === localDay(next) ? "tomorrow" : shortDay(at, today)
}

/** True for a row of a settled thread, in a search too. */
export const isSettledRow = ({ thread }: ThreadItem): boolean =>
  isSettled(thread.summary)
