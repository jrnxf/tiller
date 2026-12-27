// What a change on the hub makes old in the page: the frames of the event
// stream (`/api/events`), and the reads that each one starts again.
import { useQueryClient, type QueryKey } from "@tanstack/react-query"
import * as React from "react"

import { keys } from "./keys"
import { followLive } from "./live-stream"
import { refresh } from "./refresh"
import { tabFetch } from "./tab-streams"
import { readsHost } from "@/lib/shell"

/**
 * The reads that go old with each frame of one stream, by the name of the
 * frame. Each request starts with a `snapshot`. A second one says that the
 * stream was down: a change in that time sent no frame, so each read goes
 * old.
 */
export function liveChanges(): (frame: string) => readonly QueryKey[] {
  let seen = false
  return (frame) => {
    switch (frame) {
      case "snapshot": {
        const again = seen
        seen = true
        return again ? [keys.automations, keys.repositoryMarks] : []
      }
      // A save, a pause or a run of an automation, in any app.
      case "automations":
        return [keys.automations]
      // An upload, a removal or a new icon of a repository. The same read
      // names the repositories with a run profile.
      case "marks":
      case "profiles":
        return [keys.repositoryMarks]
      default:
        return []
    }
  }
}

/** One `/api/events` stream for the whole shell. */
export function useLiveChanges(): void {
  const client = useQueryClient()
  React.useEffect(() => {
    // The desktop shell reads no host (desktop shell spec 5.4), so it has no
    // stream.
    if (!readsHost) return
    const oldAfter = liveChanges()
    return followLive({
      fetch: tabFetch,
      url: "/api/events",
      onFrame: (frame) => {
        for (const key of oldAfter(frame)) void refresh(client, key)
      },
    })
  }, [client])
}
