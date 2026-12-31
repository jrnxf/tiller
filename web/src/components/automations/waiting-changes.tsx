// The changes of the automations that wait on this device for a machine of
// the page (no server spec 5.8): what waits, and the way to take it back.
// Nothing on the screen looks as if the change is done already: the machine
// can still start a run before it gets a pause.
import {
  lossOf,
  refusalText,
  type OutboxAnswer,
  type OutboxRow,
  type QueuedChange,
} from "@jrnxf/tiller/chat/client"
import { ClockIcon } from "lucide-react"
import * as React from "react"

import { outboxAt, runnerAt, useAllWaiting } from "@/api/outbox"
import { toast } from "@/components/ui/toast"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

export type WaitingChange = {
  /** The key of the machine that it waits for. */
  machine: string
  row: OutboxRow
  change: QueuedChange
}

/** A change that a machine answers at once shows no line. */
const SHOW_MS = 4000
const UNDO_MS = 8000

const wordsOf = (error: unknown) =>
  error instanceof Error ? error.message : "It did not work. Try again."

/** The changes that wait for each machine, the oldest of a machine first. */
export function useWaitingChanges(): readonly WaitingChange[] {
  const rows = useAllWaiting()
  return React.useMemo(
    () =>
      rows.flatMap(({ machine, row }) =>
        row.body.kind === "change"
          ? [{ machine, row, change: row.body.change }]
          : [],
      ),
    [rows],
  )
}

/** The automations with a change that the machine did not answer yet. */
export function useHeldAutomations(): ReadonlySet<string> {
  const changes = useWaitingChanges()
  return React.useMemo(
    () =>
      new Set(
        changes.flatMap(({ row, change }) =>
          row.state === "waiting" && change.automation !== null
            ? [change.automation]
            : [],
        ),
      ),
    [changes],
  )
}

/** The name that the owner gave a new automation. */
export function nameOfChange({ body }: QueuedChange): string {
  const name =
    typeof body === "object" && body !== null && "name" in body
      ? body.name
      : null
  return typeof name === "string" && name !== "" ? name : "New automation"
}

const WHAT: Record<string, string> = {
  pause: "Pause",
  resume: "Resume",
  delete: "Delete",
  restore: "Restore",
  change: "Edit",
  "clear-note": "Clear note",
}

/** A run can start before the machine gets one of these. */
const UNTIL_THEN: Record<string, string> = {
  pause: " Until then, it goes on.",
  delete: " Until then, it goes on.",
  change: " Until then, it goes on without the edit.",
}

/** "Edit did not work.", with the reason. */
export function refusedChangeWords({ row, change }: WaitingChange): string {
  const what = WHAT[change.does]
  const why =
    refusalText(row.reason?.message ?? null, row) ?? "The machine refused it."
  return what === undefined ? why : `${what} did not work. ${why}`
}

function lineOf(one: WaitingChange, name: string): string {
  const { row, change } = one
  if (row.state === "refused") return refusedChangeWords(one)
  const what = WHAT[change.does]
  if (row.starts > 0) {
    const sent = `sent to ${name}, no answer yet${lossOf(row)}.`
    return what === undefined
      ? `${sent[0]?.toUpperCase() ?? ""}${sent.slice(1)}`
      : `${what} ${sent}`
  }
  if (what === undefined) return `Waiting for ${name}${lossOf(row)}.`
  return `${what} waits for ${name}${lossOf(row)}.${UNTIL_THEN[change.does] ?? ""}`
}

/** One change that waits, with "Take back". A refused one says why. */
function ChangeLine({
  one,
  name,
  align = "start",
}: {
  one: WaitingChange
  /** The name of the machine. */
  name: string
  align?: "start" | "center"
}) {
  const { machine, row, change } = one
  const outbox = outboxAt(machine)
  const refused = row.state === "refused"
  const [busy, setBusy] = React.useState(false)
  const act = (work: () => Promise<OutboxAnswer | void>) => {
    setBusy(true)
    work()
      .catch((error: unknown) => {
        toast.add({
          title: "It did not work",
          description: wordsOf(error),
          timeout: UNDO_MS,
        })
      })
      .finally(() => setBusy(false))
  }
  const takeBack = async () => {
    if ((await outbox?.takeBack(row.id)) !== true) return
    offerUndo(one, "Taken back")
  }
  const remove = async () => {
    if ((await outbox?.remove(row.id)) !== true) return
    offerUndo(one, "Removed")
  }
  const button = (label: string, command: string, run: () => void) => (
    <button
      type="button"
      data-command={command}
      disabled={busy}
      onClick={run}
      // Above the link of the row. The reach is larger than the text.
      className="relative rounded-sm font-medium whitespace-nowrap text-foreground underline-offset-2 outline-none after:absolute after:-inset-x-1 after:-inset-y-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
    >
      {label}
    </button>
  )
  return (
    <div
      data-slot="waiting-change"
      data-does={change.does}
      data-state={row.state}
      role={refused ? "alert" : "status"}
      className={cn(
        "flex gap-1.5 text-xs leading-4.5",
        align === "center" ? "items-center" : "items-start",
        refused ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <ClockIcon
        aria-hidden
        className={cn("size-3 shrink-0", align === "start" && "mt-0.75")}
      />
      <p className="min-w-0 text-pretty wrap-anywhere">
        {lineOf(one, name)}
        {refused ? (
          <>
            {" "}
            {button("Try again", "retry-change", () =>
              act(async () => outbox?.retry(row.id)),
            )}{" "}
            <span aria-hidden>·</span>{" "}
            {button("Remove", "remove-change", () => act(remove))}
          </>
        ) : (
          row.starts === 0 && (
            <> {button("Take back", "take-back-change", () => act(takeBack))}</>
          )
        )}
      </p>
    </div>
  )
}

/** The text of a new automation or of an edit is only in the change. */
function offerUndo({ machine, change }: WaitingChange, title: string) {
  if (change.body === undefined) return
  const shown = toast.add({
    title,
    description:
      change.automation === null ? nameOfChange(change) : "Your edit is gone.",
    timeout: UNDO_MS,
    data: { undo: true },
    actionProps: {
      children: "Undo",
      onClick: () => {
        toast.close(shown)
        outboxAt(machine)
          ?.send({ kind: "change", change }, runnerAt(machine))
          .catch((error: unknown) => {
            toast.add({
              title: "It did not come back",
              description: wordsOf(error),
              timeout: UNDO_MS,
            })
          })
      },
    },
  })
}

/** Those that the owner must see now. `away`: the machine does not answer. */
function useShown(
  changes: readonly WaitingChange[],
  away: boolean,
): readonly WaitingChange[] {
  const late = useClockValue(
    (now) => changes.filter(({ row }) => now - row.at >= SHOW_MS).length,
    changes.length > 0 && !away,
  )
  // The oldest come first.
  return changes.filter(
    ({ row }, index) => away || row.state === "refused" || index < late,
  )
}

/** A machine, by the key of its source, with its name. */
type WaitsFor = { key: string; name: string }

/** The changes of one automation that wait. With none, nothing. */
export function WaitingChanges({
  automation,
  machine,
  away,
  className,
}: {
  automation: string
  machine: WaitsFor
  away: boolean
  className?: string
}) {
  const all = useWaitingChanges()
  const shown = useShown(
    all.filter(
      (one) =>
        one.machine === machine.key && one.change.automation === automation,
    ),
    away,
  )
  if (shown.length === 0) return null
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      {shown.map((one) => (
        <ChangeLine key={one.row.id} one={one} name={machine.name} />
      ))}
    </div>
  )
}

/** The new automations that wait: no machine has them yet. */
export function WaitingAutomations({
  machine,
  away,
  className,
}: {
  machine: WaitsFor
  away: boolean
  className?: string
}) {
  const all = useWaitingChanges()
  const shown = useShown(
    all.filter(
      (one) => one.machine === machine.key && one.change.automation === null,
    ),
    away,
  )
  if (shown.length === 0) return null
  return (
    <ul data-panel="waiting-automations" className={className}>
      {shown.map((one) => (
        <li key={one.row.id} className="flex min-w-0 flex-col px-3.5 py-2.5">
          <span className="min-w-0 truncate text-ui leading-5 font-medium">
            {nameOfChange(one.change)}
          </span>
          <ChangeLine one={one} name={machine.name} />
        </li>
      ))}
    </ul>
  )
}
