// What the owner does to an automation on the Automations page, from its row
// and from its receipt: one act at a time for each automation, the words of a
// refusal, and Undo after a delete.
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { useAutomationActs } from "@/api/automation-acts"
import { keys } from "@/api/keys"
import { refresh } from "@/api/refresh"
import { toast } from "@/components/ui/toast"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { AutomationAct } from "@/api/automations"

/**
 * The run starts a moment after the answer. The desktop app gets no frame of
 * it, so the page reads the list again after this time.
 */
const RUN_STARTS_MS = 2000
const UNDO_MS = 8000

export type PageAct = Exclude<AutomationAct, "restore" | "clear-note">

export type PageActs = {
  /** The automations whose act has no answer yet. */
  busy: ReadonlySet<string>
  /** The automations that the owner ran just now. The list has no run yet. */
  starting: ReadonlySet<string>
  /** Why the last act of an automation did not work, by its id. */
  errors: ReadonlyMap<string, string>
  act: (automation: Automation, what: PageAct) => void
}

const wordsOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export function usePageActs(
  /** An automation left the list. */
  onDeleted: (id: string) => void,
): PageActs {
  const client = useQueryClient()
  const { act: write } = useAutomationActs()
  const open = React.useRef(new Set<string>())
  const [busy, setBusy] = React.useState<ReadonlySet<string>>(new Set())
  const started = React.useRef(new Set<string>())
  const [starting, setStarting] = React.useState<ReadonlySet<string>>(new Set())
  const [errors, setErrors] = React.useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  const act = (automation: Automation, what: PageAct) => {
    const { id, name } = automation
    // The ref, and not the state: two presses can come before a draw.
    if (open.current.has(id)) return
    if (what === "run" && started.current.has(id)) return
    open.current.add(id)
    setBusy(new Set(open.current))
    setErrors((held) => {
      if (!held.has(id)) return held
      const next = new Map(held)
      next.delete(id)
      return next
    })
    const restore = () =>
      write(id, "restore").catch((error: unknown) => {
        toast.add({
          title: "It did not come back",
          description: wordsOf(error),
          timeout: UNDO_MS,
        })
      })
    write(id, what)
      .then(
        (done) => {
          // The row says what waits. Nothing is deleted yet.
          if (!done) return
          if (what === "run") {
            toast.add({
              title:
                automation.kind === "reminder"
                  ? "The alert goes out now"
                  : "The run starts now",
              description: name,
              timeout: 4000,
            })
            // Until the list has the run, a second press would start another.
            started.current.add(id)
            setStarting(new Set(started.current))
            setTimeout(() => {
              void refresh(client, keys.automations).finally(() => {
                started.current.delete(id)
                setStarting(new Set(started.current))
              })
            }, RUN_STARTS_MS)
          }
          if (what === "delete") {
            onDeleted(id)
            const shown = toast.add({
              title: `Deleted “${name}”`,
              timeout: UNDO_MS,
              data: { undo: true },
              actionProps: {
                children: "Undo",
                onClick: () => {
                  toast.close(shown)
                  void restore()
                },
              },
            })
          }
        },
        (error: unknown) => {
          setErrors((held) => new Map(held).set(id, wordsOf(error)))
        },
      )
      .finally(() => {
        open.current.delete(id)
        setBusy(new Set(open.current))
      })
  }
  return { busy, starting, errors, act }
}
