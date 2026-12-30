// The drafts of the threads in the storage of the window (thread screens
// issue 10, decision 0013). The composer of a thread reads its draft here.
import {
  draftStore,
  queueEditStore,
  type DraftStore,
} from "@jrnxf/tiller/chat/client"

import { windowStorage } from "./thread-sources"

export const appDrafts: DraftStore = draftStore(windowStorage)

/** The queued messages on their way back to the field of their thread. */
export const appQueueEdits = queueEditStore(windowStorage)
