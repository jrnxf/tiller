// The commands that this device sent to the mailbox of a hub (thread
// screens spec 5.10). The device keeps their ids in local storage, so the
// delivery line survives a reload. Another device has no ids, so it shows
// no line (spec 5.14). The composer writes here, and the turns read here.
import * as React from "react"

import type { SentCommand } from "@jrnxf/tiller/chat/client"

const KEY = "tiller.sent-commands.v1"

/** The most commands that a thread keeps: the oldest go first. */
const PER_THREAD = 100

type Store = Readonly<Record<string, readonly SentCommand[]>>

const NONE: readonly SentCommand[] = []

function isSent(value: unknown): value is SentCommand {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.command === "string" &&
    typeof v.draft === "string" &&
    typeof v.listed === "boolean" &&
    (v.handed === undefined || typeof v.handed === "boolean") &&
    (v.queuedAt === undefined || typeof v.queuedAt === "number")
  )
}

function read(): Store {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    if (typeof raw !== "object" || raw === null) return {}
    return Object.fromEntries(
      Object.entries(raw).map(([thread, list]) => [
        thread,
        Array.isArray(list) ? list.filter(isSent) : [],
      ]),
    )
  } catch {
    // No storage (a private window), or a value that is not JSON: the
    // lines of this page stay until it reloads.
    return store ?? {}
  }
}

let store: Store | null = null
const listeners = new Set<() => void>()

function current(): Store {
  store ??= read()
  return store
}

/**
 * Changes the list of one thread. It reads the storage again first, so a
 * write of another tab since the last read stays.
 */
function write(
  thread: string,
  change: (list: readonly SentCommand[]) => readonly SentCommand[] | null,
) {
  const fresh = read()
  // Null: nothing to change. The `storage` event brings the writes of
  // another tab.
  const list = change(fresh[thread] ?? NONE)
  if (list === null) return
  const next = { ...fresh }
  if (list.length === 0) delete next[thread]
  else next[thread] = list.slice(-PER_THREAD)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // The line still shows until the page reloads.
  }
  refresh(next)
}

function refresh(next: Store) {
  store = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Another tab of this device sent or took back a command.
  function onStorage(event: StorageEvent) {
    if (event.key !== KEY && event.key !== null) return
    store = read()
    listener()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

/** Keeps a command that the hub took into its mailbox. */
export function keepSent(thread: string, sent: SentCommand) {
  write(thread, (list) => [
    ...list.filter((s) => s.command !== sent.command),
    sent,
  ])
}

/** Marks the commands that a `session` frame listed in the mailbox. */
export function markListed(thread: string, commands: readonly string[]) {
  const fresh = (s: SentCommand) => !s.listed && commands.includes(s.command)
  write(thread, (list) =>
    list.some(fresh)
      ? list.map((s) => (fresh(s) ? { ...s, listed: true } : s))
      : null,
  )
}

/**
 * Marks the commands that left the waiting state on the hub: a frame listed
 * them as sent or refused, or the hub refused a take back as sent. Nothing
 * clears the mark: a tab with an older frame that cleared it would start a
 * write loop with a tab that sets it, through the `storage` event.
 */
export function markHanded(thread: string, commands: readonly string[]) {
  const fresh = (s: SentCommand) =>
    s.handed !== true && commands.includes(s.command)
  write(thread, (list) =>
    list.some(fresh)
      ? list.map((s) => (fresh(s) ? { ...s, listed: true, handed: true } : s))
      : null,
  )
}

/**
 * Marks the drafts that a `session` frame first listed in the queue, with
 * the time, for "Taken by the Mac".
 */
export function markQueued(
  thread: string,
  drafts: readonly string[],
  at: number,
) {
  const fresh = (s: SentCommand) =>
    s.queuedAt === undefined && drafts.includes(s.draft)
  write(thread, (list) =>
    list.some(fresh)
      ? list.map((s) => (fresh(s) ? { ...s, queuedAt: at } : s))
      : null,
  )
}

/** Forgets a command that this device took back: it shows no line. */
export function forgetSent(thread: string, command: string) {
  write(thread, (list) =>
    list.some((s) => s.command === command)
      ? list.filter((s) => s.command !== command)
      : null,
  )
}

/** The commands that this device sent to a thread. */
export function useSentCommands(thread: string | null): readonly SentCommand[] {
  return React.useSyncExternalStore(
    subscribe,
    () => (thread === null ? NONE : (current()[thread] ?? NONE)),
    () => NONE,
  )
}
