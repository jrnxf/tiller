// What the receipts of one thread share (automations spec 5.12): the live
// state of each automation, read once for the thread and not once for each
// card, the acts of the owner, and the way from a folded receipt to the card.
import {
  newestReceipts,
  type AutomationReceipt,
} from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useAutomationActs, WAITS } from "@/api/automation-acts"
import { useAutomationMachines } from "@/api/automation-machines"
import { automationsQuery, type AutomationAct } from "@/api/automations"
import { appThreadList } from "@/api/thread-sources"
import { useConversationScroller } from "@/components/ai/conversation"
import { useThreadViewEntries } from "@/components/thread/thread-log-context"
import { scrollMotion } from "@/hooks/use-media-query"

import type { Automation, AutomationPatch } from "@jrnxf/tiller/chat/protocol"

/** What the machine of the thread says about one automation. */
export type LiveState =
  /** Its first answer is on the way. */
  | { state: "loading" }
  /** `at`: when the machine said it, in ms. */
  | { state: "live"; automation: Automation; at: number }
  | { state: "deleted"; at: number }
  /** No answer of the machine is as new as the entry of the thread. */
  | { state: "unknown" }

export type ThreadAutomations = {
  threadId: string | undefined
  /** The newest receipt of each automation. */
  newest: ReadonlyMap<string, AutomationReceipt>
  live: (automation: string) => LiveState
  /**
   * Why the acts do not work now, or null. `not_connected`: this app does not
   * follow the machine of the thread.
   */
  problem: "not_connected" | "away" | null
  /** The machine of the thread, for its settings. Null while it is not known. */
  machine: { key: string | null; name: string }
  /** The automations that the owner deleted on this page. */
  deleted: ReadonlySet<string>
  /** Does an act. It rejects with the words for the owner. */
  act: (id: string, act: AutomationAct) => Promise<void>
  change: (id: string, patch: AutomationPatch) => Promise<Automation>
  /** The name of a runner: "This Mac", or the name that its owner gave. */
  runnerName: (id: string) => string
  /** The runner and the provider of the thread, to read a sentence with. */
  reader: { runner: string | null; provider: string | null }
  /** Puts the card of an automation in the reach of its folded receipts. */
  register: (id: string, card: HTMLElement) => () => void
  goTo: (id: string) => void
  toEnd: () => void
}

const Context = React.createContext<ThreadAutomations | null>(null)

/** Null outside a thread view. */
export function useThreadAutomations(): ThreadAutomations | null {
  return React.use(Context)
}

/** The name of the owner of a runner, from a thread that it holds. */
function ownerName(runner: string): string | null {
  const { all, archived } = appThreadList().snapshot()
  const row = [...all, ...archived].find(
    ({ summary }) =>
      summary.runner === runner && summary.owner?.name !== undefined,
  )
  return row?.summary.owner?.name ?? null
}

/** It must be inside the `ConversationProvider` of the thread. */
export function ThreadAutomationsProvider({
  threadId,
  runner,
  runnerName: threadRunnerName,
  provider,
  children,
}: {
  threadId: string | undefined
  /** The runner of the thread, and its name as the header of the view says. */
  runner: string | null
  runnerName: string | null
  provider: string | null
  children: React.ReactNode
}) {
  const entries = useThreadViewEntries()
  const newest = React.useMemo(() => newestReceipts(entries ?? []), [entries])
  const last = Math.max(0, ...[...newest.values()].map(({ seq }) => seq))
  // A thread and the automations that it made are on one machine.
  const machines = useAutomationMachines()
  const machine =
    runner === null ? undefined : machines.find((one) => one.runner === runner)
  const key = machine?.key ?? null
  const listAfter = (seq: number) =>
    automationsQuery(key ?? "", `${threadId ?? ""}:${seq}`)
  const query = useQuery({
    ...listAfter(last),
    enabled: last > 0 && key !== null,
  })
  // The last list that the machine gave, while the one after a new receipt is on
  // its way or fails. It is good for each automation with no newer receipt.
  const [held, setHeld] = React.useState({ threadId, seq: 0 })
  if (
    query.data !== undefined &&
    (held.threadId !== threadId || held.seq !== last)
  ) {
    setHeld({ threadId, seq: last })
  }
  const heldSeq = held.threadId === threadId ? held.seq : 0
  const before = useQuery({ ...listAfter(heldSeq), enabled: false })
  const { data, dataUpdatedAt } = query.data === undefined ? before : query
  const { errorUpdatedAt } = query
  // A machine says who it is with its first answer. Until then, it can be the
  // one of this thread.
  const nameless = machines.filter((one) => one.runner === null)
  // `errorUpdatedAt` stays while the next try runs, and `isError` does not
  // when no answer came yet. The card must not go back to its skeleton.
  const problem =
    key !== null
      ? errorUpdatedAt > query.dataUpdatedAt
        ? "away"
        : null
      : runner === null
        ? null
        : nameless.length === 0
          ? "not_connected"
          : nameless.every(({ lost }) => lost)
            ? "away"
            : null
  const [deleted, setDeleted] = React.useState<ReadonlySet<string>>(new Set())
  const cards = React.useRef(new Map<string, HTMLElement>())
  const { stopFollow, scrollToEnd } = useConversationScroller()

  const live = React.useCallback(
    (id: string): LiveState => {
      if (data === undefined) {
        return { state: problem === null ? "loading" : "unknown" }
      }
      // The list is from before this receipt.
      if ((newest.get(id)?.seq ?? 0) > heldSeq) return { state: "unknown" }
      const automation = data.find((one) => one.id === id)
      return automation === undefined
        ? { state: "deleted", at: dataUpdatedAt }
        : { state: "live", automation, at: dataUpdatedAt }
    },
    [data, dataUpdatedAt, heldSeq, newest, problem],
  )

  const { act: write, change: writeChange } = useAutomationActs()
  const act = React.useCallback(
    async (id: string, what: AutomationAct) => {
      if (!(await write(id, what))) throw new Error(WAITS)
      // After a restore, another one can delete it.
      if (what === "delete" || what === "restore") {
        setDeleted((held) => {
          const next = new Set(held)
          if (what === "delete") next.add(id)
          else next.delete(id)
          return next
        })
      }
    },
    [write],
  )
  const change = React.useCallback(
    async (id: string, patch: AutomationPatch) => {
      const changed = await writeChange(id, patch)
      if (changed === null) throw new Error(WAITS)
      return changed
    },
    [writeChange],
  )
  const register = React.useCallback((id: string, card: HTMLElement) => {
    cards.current.set(id, card)
    return () => {
      if (cards.current.get(id) === card) cards.current.delete(id)
    }
  }, [])
  const goTo = React.useCallback(
    (id: string) => {
      const card = cards.current.get(id)
      if (card === undefined) return
      stopFollow()
      card.scrollIntoView({ block: "center", behavior: scrollMotion() })
      card.focus({ preventScroll: true })
    },
    [stopFollow],
  )
  const toEnd = React.useCallback(() => {
    scrollToEnd({ behavior: scrollMotion() })
  }, [scrollToEnd])
  const runnerName = React.useCallback(
    (id: string) => {
      const known = machines.find((one) => one.runner === id)
      if (known !== undefined) return known.name
      const name = id === runner ? threadRunnerName : null
      return name ?? ownerName(id) ?? "Another machine"
    },
    [machines, runner, threadRunnerName],
  )
  const machineName = runner === null ? "The machine" : runnerName(runner)

  const value = React.useMemo<ThreadAutomations>(
    () => ({
      threadId,
      newest,
      live,
      problem,
      machine: { key, name: machineName },
      deleted,
      act,
      change,
      runnerName,
      reader: { runner, provider },
      register,
      goTo,
      toEnd,
    }),
    [
      threadId,
      newest,
      live,
      problem,
      key,
      machineName,
      deleted,
      act,
      change,
      runnerName,
      runner,
      provider,
      register,
      goTo,
      toEnd,
    ],
  )
  return <Context value={value}>{children}</Context>
}
