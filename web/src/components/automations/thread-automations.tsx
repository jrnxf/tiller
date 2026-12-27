// What the receipts of one thread share (automations spec 5.12): the live
// state of each automation, read once for the thread and not once for each
// card, the acts of the owner, and the way from a folded receipt to the card.
import {
  newestReceipts,
  type AutomationReceipt,
} from "@jrnxf/tiller/chat/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import {
  actOnAutomation,
  actProblem,
  automationsQuery,
  changeAutomation,
  putAutomation,
  type AutomationAct,
} from "@/api/automations"
import { ApiRequestError } from "@/api/client"
import { keys } from "@/api/keys"
import { protocolInfoQuery } from "@/api/protocol-source"
import { refresh } from "@/api/refresh"
import { appThreadList } from "@/api/thread-sources"
import { useConversationScroller } from "@/components/ai/conversation"
import { useThreadViewEntries } from "@/components/thread/thread-log-context"
import { scrollMotion } from "@/hooks/use-media-query"

import type { Automation, AutomationPatch } from "@jrnxf/tiller/chat/protocol"

/** What the hub says about one automation. */
export type LiveState =
  /** Its first answer is on the way. */
  | { state: "loading" }
  /** `at`: when the hub said it, in ms. */
  | { state: "live"; automation: Automation; at: number }
  | { state: "deleted"; at: number }
  /** No answer of the hub is as new as the entry of the thread. */
  | { state: "unknown" }

export type ThreadAutomations = {
  threadId: string | undefined
  /** The newest receipt of each automation. */
  newest: ReadonlyMap<string, AutomationReceipt>
  live: (automation: string) => LiveState
  /** Why the acts do not work now, or null. */
  problem: "no_hub" | "away" | null
  /** The automations that the owner deleted on this page. */
  deleted: ReadonlySet<string>
  /** Does an act. It rejects with the words for the owner. */
  act: (id: string, act: AutomationAct) => Promise<void>
  change: (id: string, patch: AutomationPatch) => Promise<void>
  /** The name of a runner: "This Mac", or the name that its owner gave. */
  runnerName: (id: string) => string
  /** The runner of this Mac, or null in a browser with none. */
  ownRunner: string | null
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
  const client = useQueryClient()
  const entries = useThreadViewEntries()
  const newest = React.useMemo(() => newestReceipts(entries ?? []), [entries])
  const last = Math.max(0, ...[...newest.values()].map(({ seq }) => seq))
  const listAfter = (seq: number) =>
    automationsQuery(`${threadId ?? ""}:${seq}`)
  const query = useQuery({ ...listAfter(last), enabled: last > 0 })
  // The last list that the hub gave, while the one after a new receipt is on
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
  const { data: info } = useQuery({ ...protocolInfoQuery, enabled: last > 0 })
  const ownRunner = info?.id ?? null
  // `errorUpdatedAt` stays while the next try runs, and `isError` does not
  // when no answer came yet. The card must not go back to its skeleton.
  const problem =
    data === null
      ? "no_hub"
      : errorUpdatedAt > query.dataUpdatedAt
        ? "away"
        : null
  const [deleted, setDeleted] = React.useState<ReadonlySet<string>>(new Set())
  const cards = React.useRef(new Map<string, HTMLElement>())
  const { stopFollow, scrollToEnd } = useConversationScroller()

  const live = React.useCallback(
    (id: string): LiveState => {
      if (data === null) return { state: "unknown" }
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

  const write = React.useCallback(
    async (call: () => Promise<Automation>) => {
      try {
        putAutomation(client, await call())
      } catch (error) {
        throw new Error(actProblem(error), { cause: error })
      } finally {
        // The shell gets no frame of the change. A refusal can mean that
        // another device changed it first.
        void refresh(client, keys.automations)
      }
    },
    [client],
  )
  const act = React.useCallback(
    async (id: string, what: AutomationAct) => {
      try {
        await write(() => actOnAutomation(id, what))
      } catch (error) {
        const cause = error instanceof Error ? error.cause : null
        if (
          what === "restore" &&
          cause instanceof ApiRequestError &&
          cause.status === 404
        ) {
          throw new Error(
            "It was deleted more than 30 days ago, so it cannot come back.",
            { cause: error },
          )
        }
        throw error
      }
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
    (id: string, patch: AutomationPatch) =>
      write(() => changeAutomation(id, patch)),
    [write],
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
      if (id === ownRunner) return "This Mac"
      const name = id === runner ? threadRunnerName : null
      return name ?? ownerName(id) ?? "Another Mac"
    },
    [ownRunner, runner, threadRunnerName],
  )

  const value = React.useMemo<ThreadAutomations>(
    () => ({
      threadId,
      newest,
      live,
      problem,
      deleted,
      act,
      change,
      runnerName,
      ownRunner,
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
      deleted,
      act,
      change,
      runnerName,
      ownRunner,
      runner,
      provider,
      register,
      goTo,
      toEnd,
    ],
  )
  return <Context value={value}>{children}</Context>
}
