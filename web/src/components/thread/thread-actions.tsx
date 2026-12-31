// What the lines of the conversation share with the composer (thread
// screens issue 07): the client and the thread for "Retry", and the field
// of the composer, which a cut turn that waits gives the focus. The thread
// page puts it around the thread view, so the turns and the composer slot
// both read it.
import * as React from "react"

import type { ThreadTurn } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "@/api/protocol-client"

export type ThreadActions = {
  client: ProtocolClient
  threadId: string
  /**
   * The folder and the title of the thread, for the approval screen of its
   * git commands. Undefined until the summary of the thread loads.
   */
  folder: string | undefined
  title: string | undefined
  /** The field of the composer. The composer sets it. */
  field: React.RefObject<HTMLDivElement | null>
  /**
   * The cut turns that had their one chance at the focus. A turn takes the
   * focus once, when it shows: not again on each render.
   */
  focused: Set<string>
}

const ThreadActionsContext = React.createContext<ThreadActions | null>(null)

/**
 * Whether the field of the composer holds nothing: no text, no file and no
 * note. False until the composer says it. Apart from the actions, so a draft
 * that starts draws only the parts that read it.
 */
const FieldEmptyContext = React.createContext<{
  empty: boolean
  report: (empty: boolean) => void
}>({ empty: false, report: () => undefined })

/** Puts a message of the thread back in the field of the composer. */
export type EditMessage = (message: ThreadTurn["messages"][number]) => void

/** What the pencil of a message does. Null while no composer takes it. */
const EditContext = React.createContext<{
  edit: EditMessage | null
  serve: (edit: EditMessage | null) => void
}>({ edit: null, serve: () => undefined })

/**
 * The first entry of the thread that a branch can start at, or null while the
 * agent cannot branch (`can.branch`). Apart from the view, which changes with
 * each word of an answer.
 */
const BranchContext = React.createContext<{
  from: number | null
  serve: (from: number | null) => void
}>({ from: null, serve: () => undefined })

export function ThreadActionsProvider({
  client,
  threadId,
  folder,
  title,
  children,
}: {
  client: ProtocolClient
  threadId: string
  folder?: string
  title?: string
  children: React.ReactNode
}) {
  const field = React.useRef<HTMLDivElement | null>(null)
  // A new thread starts with no turn that had the focus.
  const base = React.useMemo(
    () => ({ client, threadId, field, focused: new Set<string>() }),
    [client, threadId],
  )
  const value = React.useMemo(
    () => ({ ...base, folder, title }),
    [base, folder, title],
  )
  const [empty, report] = React.useState(false)
  const draft = React.useMemo(() => ({ empty, report }), [empty])
  const [edit, setEdit] = React.useState<EditMessage | null>(null)
  // One identity, as the effect of the composer reads it.
  const serve = React.useCallback(
    (next: EditMessage | null) => setEdit(() => next),
    [],
  )
  const edits = React.useMemo(() => ({ edit, serve }), [edit, serve])
  const [branchFrom, serveBranch] = React.useState<number | null>(null)
  const branches = React.useMemo(
    () => ({ from: branchFrom, serve: serveBranch }),
    [branchFrom],
  )
  return (
    <ThreadActionsContext value={value}>
      <FieldEmptyContext value={draft}>
        <EditContext value={edits}>
          <BranchContext value={branches}>{children}</BranchContext>
        </EditContext>
      </FieldEmptyContext>
    </ThreadActionsContext>
  )
}

/** The actions of the thread page around the caller. Null outside one. */
export function useThreadActions(): ThreadActions | null {
  return React.use(ThreadActionsContext)
}

/** Whether the field of the composer holds nothing. */
export function useFieldEmpty(): boolean {
  return React.use(FieldEmptyContext).empty
}

/** Tells the page around the composer whether its field holds nothing. */
export function useReportFieldEmpty(empty: boolean): void {
  const { report } = React.use(FieldEmptyContext)
  // Before the paint and the next press.
  React.useLayoutEffect(() => {
    report(empty)
    return () => report(false)
  }, [empty, report])
}

/** Whether the message at this entry can have "Branch from here". */
export function useCanBranch(entry: number | null): boolean {
  const { from } = React.use(BranchContext)
  return from !== null && entry !== null && entry >= from
}

/**
 * Tells the messages whether the agent can branch, and after which entry:
 * `closed` is the last one that came from a deleted thread, or 0.
 */
export function useServeBranch(can: boolean, closed: number): void {
  const { serve } = React.use(BranchContext)
  React.useLayoutEffect(() => {
    serve(can ? closed + 1 : null)
    return () => serve(null)
  }, [can, closed, serve])
}

/** What the pencil of a message does, or null for no pencil. */
export function useEditMessage(): EditMessage | null {
  return React.use(EditContext).edit
}

/** The composer takes the messages of the pencils. `on` false: it takes none. */
export function useServeEdit(edit: EditMessage, on: boolean): void {
  const { serve } = React.use(EditContext)
  const now = React.useRef(edit)
  React.useLayoutEffect(() => {
    now.current = edit
  })
  React.useLayoutEffect(() => {
    if (!on) return
    serve((message) => now.current(message))
    return () => serve(null)
  }, [on, serve])
}
