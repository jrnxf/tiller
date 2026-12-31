// What the palette does to the automations (automations spec 5.15). The
// palette closes at each one, so a toast says how it went.
import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import * as React from "react"

import { useAutomationActs, WAITS } from "@/api/automation-acts"
import { automationMachines } from "@/api/automation-machines"
import { NO_ANSWER, readAutomations } from "@/api/automations"
import { keys } from "@/api/keys"
import { actOnEach, failedWords, pausable, pausedWords } from "@/api/pause-all"
import { refresh } from "@/api/refresh"
import { toast } from "@/components/ui/toast"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

/** As on the Automations page: the run starts a moment after the answer. */
const RUN_STARTS_MS = 2000
/** Undo of a pause of many. It has more to read than the Undo of one. */
const UNDO_MS = 20_000
const FAILED_MS = 8000
/** A machine that gives no list in this time does not hold the others. */
const LIST_WAIT_MS = 5000

export type PaletteActs = {
  run: (automation: Automation) => Promise<void>
  pauseAll: () => Promise<void>
  /** Null: it waits on this device for the machine. */
  created: (automation: Automation | null) => void
  /** A save failed after the owner typed the next text. */
  failed: (message: string) => void
}

export function usePaletteActs(): PaletteActs {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { act } = useAutomationActs()
  // The palette can open again before the list has the run or the pause.
  const starting = React.useRef(new Set<string>())
  const pausing = React.useRef(false)
  return React.useMemo(() => {
    // "Paused" must be true, so a pause that waits does not count.
    const reach = async (id: string, what: "pause" | "resume") => {
      if (!(await act(id, what))) throw new Error(WAITS)
    }
    const showAct = (id: string) => {
      const shown: { id?: string } = {}
      return {
        shown,
        actionProps: {
          children: "Show",
          onClick: () => {
            if (shown.id !== undefined) toast.close(shown.id)
            void navigate({ to: "/automations/$id", params: { id } })
          },
        },
      }
    }
    return {
      created: (automation) => {
        if (automation === null) {
          toast.add({
            title: "The machine did not answer yet",
            description: "The new automation waits on this device.",
            timeout: FAILED_MS,
          })
          return
        }
        const { shown, actionProps } = showAct(automation.id)
        shown.id = toast.add({
          title: `Created “${automation.name}”`,
          description: automation.words,
          timeout: FAILED_MS,
          actionProps,
        })
      },
      failed: (message) =>
        toast.add({
          title: "The automation was not saved",
          description: message,
          timeout: FAILED_MS,
        }),
      run: async ({ id, name, kind }) => {
        if (starting.current.has(id)) return
        starting.current.add(id)
        try {
          await act(id, "run")
        } catch (error) {
          starting.current.delete(id)
          toast.add({
            title: `“${name}” did not start`,
            description: error instanceof Error ? error.message : String(error),
            timeout: FAILED_MS,
          })
          return
        }
        const { shown, actionProps } = showAct(id)
        shown.id = toast.add({
          title:
            kind === "reminder"
              ? "The alert goes out now"
              : "The run starts now",
          description: name,
          timeout: 4000,
          actionProps,
        })
        setTimeout(() => {
          void refresh(client, keys.automations).finally(() =>
            starting.current.delete(id),
          )
        }, RUN_STARTS_MS)
      },
      pauseAll: async () => {
        if (pausing.current) return
        pausing.current = true
        try {
          // The lists of now: another device can have changed them. No query
          // reads them, because the close of the palette can cancel its read.
          const limit = AbortSignal.timeout(LIST_WAIT_MS)
          const lists = await Promise.allSettled(
            automationMachines.keys().map((key) => readAutomations(key, limit)),
          )
          const read = lists.flatMap((list) =>
            list.status === "fulfilled" ? [list.value] : [],
          )
          if (read.length === 0) throw new Error(NO_ANSWER)
          const active = pausable(read.flat())
          // "Pause all" must not claim more than it did.
          if (read.length < lists.length) {
            toast.add({
              title: "A machine did not answer",
              description: "Its automations are not paused.",
              timeout: FAILED_MS,
            })
          }
          if (active.length === 0) {
            toast.add({
              title: "No automation is active",
              description: "Reminders still come.",
              timeout: 4000,
            })
            return
          }
          const paused = await actOnEach(active, (id) => reach(id, "pause"))
          const undo = async () => {
            // Only what this pause reached: one that the owner paused before
            // stays paused.
            const back = await actOnEach(paused.done, (id) =>
              reach(id, "resume"),
            )
            if (back.failed.length === 0) return
            toast.add({
              title: "Not each automation is active again",
              description: failedWords(back, "resume"),
              timeout: FAILED_MS,
            })
          }
          const shown = toast.add({
            ...pausedWords(paused),
            timeout: UNDO_MS,
            data: { undo: true },
            ...(paused.done.length > 0 && {
              actionProps: {
                children: "Undo",
                onClick: () => {
                  toast.close(shown)
                  void undo()
                },
              },
            }),
          })
        } catch {
          toast.add({
            title: "Nothing was paused",
            description: NO_ANSWER,
            timeout: FAILED_MS,
          })
        } finally {
          pausing.current = false
        }
      },
    }
  }, [client, navigate, act])
}
