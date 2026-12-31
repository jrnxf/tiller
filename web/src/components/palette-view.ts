// The items of the palette (desktop shell spec 5.11, issue 08): "Go to",
// then threads, then the messages that the log search found. The automations
// have a group too, and a sentence that asks for one gives the first row
// (automations spec 5.15). Pure, so the
// palette reads it on each key press: the thread search runs in the shared
// core (`searchThreads`), and the palette passes in what the log search
// (thread protocol 5.22) gave so far.
import {
  bandLabelOf,
  placeLabel,
  restAge,
  searchThreads,
  titleHolds,
  titleOf,
  wordsOf,
  type ListThread,
  type LogSearch,
} from "@jrnxf/tiller/chat/client"
import {
  isSettled,
  isSnoozeHeld,
  markedParts,
  matchIndex,
  plainLine,
  searchTerms,
} from "@jrnxf/tiller/chat/protocol"
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  BotIcon,
  ChartGanttIcon,
  CheckCheckIcon,
  FileDiffIcon,
  FolderOpenIcon,
  InboxIcon,
  Maximize2Icon,
  MessageSquareIcon,
  NetworkIcon,
  PauseIcon,
  PencilIcon,
  PlusIcon,
  SquareDashedIcon,
  SquareTerminalIcon,
  Undo2Icon,
  type LucideIcon,
} from "lucide-react"

import { activeCount, runLabel, runOff } from "@/api/automation-rows"
import { asksForAutomation } from "@/api/sentence-cue"
import { newThreadPage, screens, settingsScreen } from "@/components/nav"
import { newThreadKey, type KeyId } from "@/lib/keys"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

/** A "Go to" item that is not a route: the shell does it. */
export type PaletteAction =
  | "new-thread-no-folder"
  | "full-list"
  | "needs-you"
  | "archived"
  | "settings"
  | "machines"
  | "usage"
  | "repositories"
  // Only while the open thread has a changed file (review screen spec 3.1).
  | "review"
  // Only while the open thread has child threads (thread family spec 5.7).
  | "thread-view-chat"
  | "thread-view-tree"
  | "thread-view-timeline"
  | "family-subagents"
  // The commands of the open thread. The shell gives a handler only to those
  // that fit its state, so one of Settle and Un-settle shows.
  | "terminal"
  | "open-folder"
  | "rename-thread"
  | "settle-thread"
  | "unsettle-thread"
  | "snooze-thread"
  | "wake-thread"
  | "archive-thread"
  | "unarchive-thread"

/** The routes of the "Go to" group (spec 5.15). */
export type GoToRoute =
  | (typeof screens)[keyof typeof screens]["to"]
  | typeof newThreadPage.to

export type GoTo = {
  id: string
  label: string
  icon: LucideIcon
  /** The row of the key table whose key the item shows. */
  key?: KeyId
} & ({ to: GoToRoute } | { action: PaletteAction })

/**
 * The "Go to" group, in its order (spec 5.11): the four of the owner's
 * mocks, the sections of the settings dialog, and last the Archived view. The screens come from the one list of `nav.ts`. The
 * keys task (issue 11) takes this table over with the key table.
 */
export const goToTable: readonly GoTo[] = [
  {
    id: "full-list",
    label: "Full list of threads",
    icon: Maximize2Icon,
    key: "full-list",
    action: "full-list",
  },
  {
    id: "thread-view-chat",
    label: "Chat of this thread",
    icon: MessageSquareIcon,
    action: "thread-view-chat",
  },
  {
    id: "thread-view-tree",
    label: "Tree of this thread",
    icon: NetworkIcon,
    action: "thread-view-tree",
  },
  {
    id: "thread-view-timeline",
    label: "Timeline of this thread",
    icon: ChartGanttIcon,
    action: "thread-view-timeline",
  },
  {
    id: "family-subagents",
    label: "Show or hide the subagents",
    icon: BotIcon,
    action: "family-subagents",
  },
  {
    id: "review",
    label: "Review changes",
    icon: FileDiffIcon,
    key: "review",
    action: "review",
  },
  {
    id: "terminal",
    label: "Show or hide the terminal",
    icon: SquareTerminalIcon,
    key: "terminal",
    action: "terminal",
  },
  {
    id: "open-folder",
    label: "Open the folder of this thread",
    icon: FolderOpenIcon,
    key: "open-in-editor",
    action: "open-folder",
  },
  {
    id: "rename-thread",
    label: "Rename this thread",
    icon: PencilIcon,
    action: "rename-thread",
  },
  {
    id: "needs-you",
    label: "Needs you",
    icon: InboxIcon,
    key: "needs-you",
    action: "needs-you",
  },
  { ...screens.automations, key: "automations" },
  screens.board,
  { ...newThreadPage, key: newThreadKey },
  {
    id: "new-thread-no-folder",
    label: "New thread with no project",
    icon: SquareDashedIcon,
    key: "new-thread-no-folder",
    action: "new-thread-no-folder",
  },
  // The settings dialog opens over the page, each row at its section
  // (settings dialog spec 5.2).
  ...(["machines", "usage", "repositories"] as const).map((id): GoTo => ({
    id: screens[id].id,
    label: screens[id].label,
    icon: screens[id].icon,
    action: id,
  })),
  {
    id: settingsScreen.id,
    label: settingsScreen.label,
    icon: settingsScreen.icon,
    key: "settings",
    action: "settings",
  },
  {
    id: "archived",
    label: "Archived threads",
    icon: ArchiveIcon,
    action: "archived",
  },
  // After the Archived view, so Enter on "archive" opens it, as before, and
  // does not archive the open thread.
  {
    id: "settle-thread",
    label: "Settle this thread",
    icon: CheckCheckIcon,
    key: "thread-settle",
    action: "settle-thread",
  },
  {
    id: "unsettle-thread",
    label: "Un-settle this thread",
    icon: Undo2Icon,
    key: "thread-unsettle",
    action: "unsettle-thread",
  },
  {
    id: "snooze-thread",
    label: "Snooze this thread until tomorrow",
    icon: AlarmClockIcon,
    key: "thread-snooze",
    action: "snooze-thread",
  },
  {
    id: "wake-thread",
    label: "Wake this thread now",
    icon: AlarmClockOffIcon,
    key: "thread-wake",
    action: "wake-thread",
  },
  {
    id: "archive-thread",
    label: "Archive this thread",
    icon: ArchiveIcon,
    action: "archive-thread",
  },
  {
    id: "unarchive-thread",
    label: "Unarchive this thread",
    icon: ArchiveRestoreIcon,
    action: "unarchive-thread",
  },
]

/** A command of the "Automations" group. */
export type AutomationCommand = "new-automation" | "pause-automations"

const automationCommands: readonly {
  id: AutomationCommand
  label: string
  icon: LucideIcon
}[] = [
  { id: "new-automation", label: "New automation", icon: PlusIcon },
  { id: "pause-automations", label: "Pause all automations", icon: PauseIcon },
]

/**
 * An item of the palette. `value` is its key; `label` is the text the field
 * shows when the item is picked.
 */
export type PaletteItem =
  | {
      /** The sentence in the field, read as an automation. */
      kind: "sentence"
      value: "sentence"
      label: string
      hint: null
    }
  | {
      kind: "command"
      value: string
      label: string
      command: AutomationCommand
      icon: LucideIcon
      hint: string | null
    }
  | {
      /** "Run now: Write my standup". */
      kind: "run"
      value: string
      label: string
      automation: Automation
      /** Why it starts nothing now, or null. */
      off: string | null
      hint: string | null
    }
  | {
      kind: "go"
      value: string
      label: string
      goTo: GoTo
      hint: string | null
    }
  | {
      kind: "thread"
      value: string
      label: string
      thread: ListThread
      /** The name of the place (`placeLabel`). */
      place: string
      hint: string | null
    }
  | {
      kind: "hit"
      value: string
      /** The title of the thread. */
      label: string
      /** The line of the message, with the words that were found marked. */
      line: HitPart[]
      thread: ListThread
      /** The entry of the hit: the thread opens there. */
      seq: number
      /** The words of the search: the thread opens where they stand. */
      words: string
      /** The age of the message. */
      hint: string | null
    }

/** A part of the line of a message, as plain text. */
export type HitPart = { text: string; marked: boolean }

export type PaletteGroup = {
  value: "Sentence" | "Go to" | "Automations" | "Threads" | "Messages"
  items: PaletteItem[]
  /**
   * The rows of a late answer that belong above the marked row. They come
   * last, in a group of their own (`holdPlace`).
   */
  late?: true
  /** The matches past the cap that the group does not draw. */
  more: number
  /**
   * The log search runs and has no hit to show yet: skeleton rows. Base UI
   * draws no group with no items, so the palette draws them below its list,
   * and the group of hits is the last one.
   */
  pending?: boolean
  /**
   * The answer of the query has more threads than it gave: "Refine your
   * search", the last row of the group, or below the list with no hit.
   */
  refine?: boolean
}

/**
 * The log search as the palette knows it: none (a short query, or a source
 * with no search path), running, or its last answer. `words` are the words
 * of that answer: while the search of new words waits or runs, they are
 * the words of the last one.
 */
export type PaletteLogSearch =
  | { state: "off" }
  | { state: "pending" }
  | { state: "done"; words: string; search: LogSearch }

/**
 * The characters of a hit row before the match. The snippet holds up to
 * 240 characters around the match, and a row shows about 60, so the row
 * starts near the match.
 */
const HIT_LEAD = 24

/**
 * The line of a hit row: the snippet with no marks of Markdown, from a little
 * before the match.
 */
export function hitLine(snippet: string, query: string): HitPart[] {
  const q = query.trim()
  const plain = plainLine(snippet)
  // The words of a query can be a mark of Markdown, or stand around one.
  const line = matchIndex(plain, q) < 0 ? snippet : plain
  const at = matchIndex(line, q)
  if (at <= HIT_LEAD) return markedParts(line, q)
  const space = line.lastIndexOf(" ", at - HIT_LEAD)
  const from = space < 0 ? at - HIT_LEAD : space + 1
  return markedParts(`…${line.slice(from)}`, q)
}

/**
 * The most threads the palette draws. The search reads every summary, and
 * the best matches show. With 200 threads and no cap, a key press took 24ms,
 * over one frame (issue 08). A last row names the rest.
 */
export const PALETTE_THREADS = 20

function holds(words: readonly string[], ...fields: string[]): boolean {
  const text = fields.join("\n").toLowerCase()
  return words.every((word) => text.includes(word))
}

/** The word of a thread that is out of the active list, before its place. */
function hintOf({ summary }: ListThread, now: number): string | null {
  if (summary.state === "ended") return bandLabelOf(summary, now).text
  if (isSnoozeHeld(summary, now)) return "Snoozed"
  return isSettled(summary) ? "Settled" : null
}

/** The last row of a capped threads group: "12 more threads. Type to narrow." */
export function moreLabel(more: number): string {
  return `${more} more ${more === 1 ? "thread" : "threads"}. Type to narrow.`
}

/**
 * The commands of the automations, and one row for each automation whose
 * name the owner types. An empty field lists no automation.
 */
function automationItems(
  query: string,
  automations: readonly Automation[] | undefined,
): PaletteItem[] {
  const words = wordsOf(query)
  const active = automations === undefined ? null : activeCount(automations)
  const commands = automationCommands
    // The plural too, or "automations" does not find "New automation".
    .filter(({ label }) => holds(words, label, "automations"))
    .map(({ id, label, icon }): PaletteItem => ({
      kind: "command",
      value: `command:${id}`,
      label,
      command: id,
      icon,
      hint:
        id === "pause-automations" && active !== null
          ? `${active} active`
          : null,
    }))
  if (words.length === 0) return commands
  const runs = (automations ?? []).flatMap((automation): PaletteItem[] => {
    const label = `${runLabel(automation)}: ${automation.name}`
    if (!holds(words, label)) return []
    const off = runOff(automation)
    return [
      {
        kind: "run",
        value: `run:${automation.id}`,
        label,
        automation,
        off,
        hint: off,
      },
    ]
  })
  return [...commands, ...runs]
}

function keyOf(thread: ListThread): string {
  return `${thread.source}:${thread.summary.id}`
}

/**
 * The groups of the palette for a query. An action with no handler hides
 * its item. An ended thread shows, with "Ended 2d" as its hint. An archived
 * one shows only for a query, with a label.
 */
export function paletteGroups(input: {
  query: string
  /** Each thread of the sources, archived and ended ones too. */
  threads: readonly ListThread[]
  needsCount: number
  actions: ReadonlySet<PaletteAction>
  now: number
  /** The log search of the query. Left out, the palette has none. */
  logSearch?: PaletteLogSearch
  /** False with no machine: nothing makes or runs an automation then. */
  hasAutomations?: boolean
  /** The automations of each machine that gave its list. */
  automations?: readonly Automation[] | undefined
}): PaletteGroup[] {
  const words = wordsOf(input.query)
  const go: PaletteItem[] = goToTable
    .filter((goTo) => !("action" in goTo) || input.actions.has(goTo.action))
    .filter((goTo) => holds(words, goTo.label))
    .map((goTo) => ({
      kind: "go",
      value: `go:${goTo.id}`,
      label: goTo.label,
      goTo,
      hint:
        goTo.id === "needs-you" && input.needsCount > 0
          ? `${input.needsCount} waiting`
          : null,
    }))
  const logSearch = input.logSearch ?? { state: "off" }
  // The archived threads come with the answer of the log search. The list
  // wins: it knows of a thread that left the archive since then.
  const byKey = new Map(input.threads.map((thread) => [keyOf(thread), thread]))
  if (logSearch.state === "done") {
    for (const thread of logSearch.search.archived) {
      if (!byKey.has(keyOf(thread))) byKey.set(keyOf(thread), thread)
    }
  }
  const found = searchThreads(
    [...byKey.values()].filter(
      (thread) => words.length > 0 || !thread.summary.archived,
    ),
    input.query,
  )
  const threads: PaletteItem[] = found
    .slice(0, PALETTE_THREADS)
    .map((thread) => {
      const place = placeLabel(thread.summary.place)
      return {
        kind: "thread",
        value: `thread:${keyOf(thread)}`,
        label: titleOf(thread.summary),
        thread,
        place,
        hint: hintOf(thread, input.now) ?? place,
      }
    })
  // A thread that shows by its title does not show again by a message. One
  // that shows by its branch or model does: its message says more.
  const drawn = new Set(
    threads.flatMap((item) =>
      item.kind === "thread" && titleHolds(item.thread.summary, words)
        ? [keyOf(item.thread)]
        : [],
    ),
  )
  // An answer of other words: the search of the query waits or runs. Only
  // a hit whose text or title holds each word of the query stays, so Enter
  // does not open a thread that the query does not find. The snippet is a part
  // of the message, so this test can drop a hit that the index finds. That
  // lasts one search round trip at most: the answer for the query replaces
  // the old one, and a hit of the current words is never tested.
  const query = input.query.trim()
  const stale =
    logSearch.state === "done" && logSearch.words !== query.normalize("NFC")
  // One or two letters find titles only.
  const searchesText = searchTerms(query).long.length > 0
  const hits: PaletteItem[] =
    logSearch.state !== "done" || !searchesText
      ? []
      : logSearch.search.hits.flatMap((hit) => {
          const key = `${hit.source}:${hit.thread}`
          const thread = byKey.get(key)
          // A thread that the list has not read yet has no title to show.
          if (thread === undefined || drawn.has(key)) return []
          const { summary } = thread
          if (stale && !holds(words, hit.snippet, titleOf(summary))) return []
          const at = hit.at ?? summary.lastAt
          return [
            {
              kind: "hit",
              value: `hit:${key}`,
              label: titleOf(summary),
              line: hitLine(hit.snippet, query),
              thread,
              seq: hit.seq,
              words: query,
              hint: at === null ? null : restAge(input.now - at),
            } satisfies PaletteItem,
          ]
        })
  const automations: PaletteGroup = {
    value: "Automations",
    items:
      input.hasAutomations === true
        ? automationItems(input.query, input.automations)
        : [],
    more: 0,
  }
  // "New automation" comes before the threads. A pause or a run does not: Enter
  // on the words of a thread opens it, and acts on no automation.
  const early = automations.items.some(
    (item) => item.kind === "command" && item.command === "new-automation",
  )
  const sentence: PaletteItem[] =
    input.hasAutomations === true &&
    // The words of a thread are a search, and a read costs a model turn. An
    // archived thread comes late, and takes no row away.
    found.every((thread) => thread.summary.archived) &&
    asksForAutomation(input.query)
      ? [
          {
            kind: "sentence",
            value: "sentence",
            label: input.query,
            hint: null,
          },
        ]
      : []
  const groups: PaletteGroup[] = [
    { value: "Sentence", items: sentence, more: 0 },
    { value: "Go to", items: go, more: 0 },
    ...(early ? [automations] : []),
    {
      value: "Threads",
      items: threads,
      more: Math.max(0, found.length - PALETTE_THREADS),
    },
    ...(early ? [] : [automations]),
    {
      value: "Messages",
      items: hits,
      more: 0,
      // An old answer with no hit left is no answer yet.
      pending:
        searchesText &&
        (logSearch.state === "pending" || (stale && hits.length === 0)),
      refine:
        searchesText &&
        logSearch.state === "done" &&
        !stale &&
        logSearch.search.more,
    },
  ]
  return groups.filter(
    (group) =>
      group.items.length > 0 || group.pending === true || group.refine === true,
  )
}

/** The key of a group: a late one stands beside the group that it is of. */
export function groupKey(group: PaletteGroup): string {
  return group.late === true ? `${group.value}:late` : group.value
}

/**
 * The next groups of the same query, with the marked row in its place. A
 * late answer can put rows above that row, and then Enter or a click opens
 * another thread than the one that the owner looks at. So the rows down to
 * the marked one stay as `shown` has them, each in its new version. The
 * rest follows, and the rows that belong above come last, as `late` groups.
 */
export function holdPlace(
  shown: readonly PaletteGroup[],
  next: readonly PaletteGroup[],
  marked: string | undefined,
): readonly PaletteGroup[] {
  const at = shown.findIndex((group) =>
    group.items.some((item) => item.value === marked),
  )
  const last = shown[at]
  // The row of a sentence has its own place and foot: it is not held.
  const hasSentence = (groups: readonly PaletteGroup[]) =>
    groups.some((group) => group.value === "Sentence")
  if (last === undefined || hasSentence(shown) !== hasSentence(next)) {
    return next
  }
  const fresh = new Map(
    next.flatMap((group) => group.items.map((item) => [item.value, item])),
  )
  const held = new Set<string>()
  const top = shown.slice(0, at + 1).map((group): PaletteGroup => {
    const end = group.items.findIndex((item) => item.value === marked)
    const items = end < 0 ? group.items : group.items.slice(0, end + 1)
    for (const item of items) held.add(item.value)
    const now = next.find((one) => groupKey(one) === groupKey(group))
    return {
      ...(now ?? { value: group.value, more: 0 }),
      ...(group.late === true && { late: true }),
      items: items.map((item) => fresh.get(item.value) ?? item),
    }
  })
  const topKeys = new Set(top.map(groupKey))
  const place = next.findIndex((group) => groupKey(group) === groupKey(last))
  const below: PaletteGroup[] = []
  const late: PaletteGroup[] = []
  for (const [index, group] of next.entries()) {
    const items = group.items.filter((item) => !held.has(item.value))
    const again = topKeys.has(groupKey(group))
    if (index === place) {
      top.at(-1)?.items.push(...items)
    } else if (index > place && !again) {
      below.push({ ...group, items })
    } else if (items.length > 0) {
      const own = top.find((one) => groupKey(one) === `${group.value}:late`)
      if (own !== undefined) own.items.push(...items)
      // The group above says how many more there are.
      else
        late.push({ ...group, items, late: true, more: again ? 0 : group.more })
    }
  }
  return [...top, ...below, ...late]
}
