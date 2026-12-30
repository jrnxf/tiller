// The refused commands with no other place on the screen (no server spec
// 5.5): a message for a thread that is gone, or a change of an automation
// that is gone. Each other refused one shows on its thread or automation.
import { plainFiles, plainLinks } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { useAutomations } from "@/api/automations"
import { outboxAt, useAllWaiting } from "@/api/outbox"
import { useThreadListValue } from "@/app/thread-list"
import {
  refusedChangeWords,
  useWaitingChanges,
} from "@/components/automations/waiting-changes"
import { CopyAction } from "@/components/chat/copy-action"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type Lost = {
  id: string
  /** The key of the machine that refused it. */
  machine: string
  title: string
  why: string
  text: string | null
}

/** The refused messages for a thread that their machine does not list. */
function useLostMessages(): Lost[] {
  const messages = useAllWaiting().flatMap(({ machine, row }) =>
    row.state === "refused" &&
    row.body.kind === "command" &&
    row.body.command.type === "message.send"
      ? [{ machine, row, command: row.body.command }]
      : [],
  )
  // Only the list of now of the machine says that a thread is gone there. A
  // key, because the reader takes no array.
  const lost = useThreadListValue(({ sources, all }) => {
    if (messages.length === 0) return ""
    const sure = new Set(
      sources.flatMap(({ config, loaded, connection }) =>
        loaded && connection === "open" ? [config.key] : [],
      ),
    )
    const known = new Set(
      all.map(({ source, summary }) => `${source} ${summary.id}`),
    )
    return messages
      .filter(
        ({ machine, command }) =>
          sure.has(machine) && !known.has(`${machine} ${command.thread}`),
      )
      .map(({ row }) => row.id)
      .join(" ")
  }).split(" ")
  return messages
    .filter(({ row }) => lost.includes(row.id))
    .map(({ machine, row, command: { draft } }) => ({
      id: row.id,
      machine,
      title: plainLinks(draft.text).trim() || "A message with no text",
      why: row.reason?.message ?? "The machine refused it.",
      text: plainFiles(draft.text),
    }))
}

type Place = { phone: boolean }

/** With no refused command that lost its place, nothing. */
export function LostCommands({ phone = false }: Partial<Place>) {
  const messages = useLostMessages()
  const changes = useWaitingChanges().some(
    ({ row, change }) => row.state === "refused" && change.automation !== null,
  )
  // The list of the automations is a read, so only a refused change asks.
  return changes ? (
    <WithChanges phone={phone} messages={messages} />
  ) : (
    <List phone={phone} lost={messages} />
  )
}

function WithChanges({ phone, messages }: Place & { messages: Lost[] }) {
  const { parts } = useAutomations()
  const changes = useWaitingChanges().flatMap((one): Lost[] => {
    const { machine, row, change } = one
    if (row.state !== "refused" || change.automation === null) return []
    const keeper = parts.find((part) => part.machine.key === machine)
    if (keeper === undefined || keeper.away) return []
    // Undefined: the list of that machine did not come yet.
    const known = keeper.automations
    if (known?.some(({ id }) => id === change.automation) !== false) return []
    return [
      {
        id: row.id,
        machine,
        title: "An automation that is gone",
        why: refusedChangeWords(one),
        text: null,
      },
    ]
  })
  return <List phone={phone} lost={[...messages, ...changes]} />
}

function List({ phone, lost }: Place & { lost: Lost[] }) {
  if (lost.length === 0) return null
  return (
    <section
      data-panel="lost-commands"
      className={cn("flex shrink-0 flex-col", phone ? "mt-0.5" : "gap-0.5")}
    >
      <h2
        className={cn(
          "flex h-7 items-center gap-2 text-xs font-semibold text-muted-foreground",
          !phone && "px-2",
        )}
      >
        Failed
        <span className="meta-size font-normal num">{lost.length}</span>
      </h2>
      <ul>
        {lost.map((one) => (
          <Row key={one.id} one={one} phone={phone} />
        ))}
      </ul>
    </section>
  )
}

function Row({ one, phone }: Place & { one: Lost }) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      await outboxAt(one.machine)?.remove(one.id)
    } catch {
      setError("It did not work. Try again.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <li
      data-row={one.id}
      className={cn(
        "flex min-w-0 flex-col gap-0.5",
        phone ? "border-b py-2.5 last:border-b-0" : "px-2 py-2",
      )}
    >
      <p
        className={cn(
          "line-clamp-3 wrap-anywhere",
          phone ? "text-base/5.5" : "text-sm",
        )}
      >
        {one.title}
      </p>
      <p role="alert" className="text-xs text-pretty text-destructive">
        {error ?? one.why}
      </p>
      <div className="flex items-center justify-end gap-1">
        {one.text !== null && one.text !== "" && <CopyAction text={one.text} />}
        <Button
          size={phone ? "touch" : "xs"}
          variant="ghost"
          data-command="remove-lost-command"
          disabled={busy}
          onClick={() => void remove()}
        >
          Remove
        </Button>
      </div>
    </li>
  )
}
