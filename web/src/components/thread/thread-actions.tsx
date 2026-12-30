// What the lines of the conversation share with the composer (thread
// screens issue 07): the client and the thread for "Retry", and the field
// of the composer, which a cut turn that waits gives the focus. The thread
// page puts it around the thread view, so the turns and the composer slot
// both read it.
import * as React from "react"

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
  return <ThreadActionsContext value={value}>{children}</ThreadActionsContext>
}

/** The actions of the thread page around the caller. Null outside one. */
export function useThreadActions(): ThreadActions | null {
  return React.use(ThreadActionsContext)
}
