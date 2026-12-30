// The bytes of a file: of the draft, from this device, or of a message, from
// the machine of the thread. The bytes come with its credential, so a picture
// shows from an object URL: an <img> cannot send the header.
import { queryOptions, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { toast } from "@/components/ui/toast"

import type { QueryClient } from "@tanstack/react-query"

import type { ProtocolClient } from "@/api/protocol-client"

/** A file that the app can show, before or after the send. */
export type ViewFile = {
  /** The id of a sent file, or the key of a file of the draft. */
  key: string
  name: string
  /** What the agent wrote under an image of its reply. */
  caption?: string
  kind: "image" | "file"
  bytes: number
  /** The bytes on this device. Null: the machine of the thread has them. */
  local: File | null
}

const fileKey = (threadId: string | null, id: string) =>
  ["protocol", "file", threadId, id] as const

/** The read of the bytes of one file. */
export function fileBytes(
  client: ProtocolClient | null,
  threadId: string | null,
  file: ViewFile,
) {
  const { local, key } = file
  return queryOptions({
    queryKey: fileKey(local === null ? threadId : null, key),
    queryFn: async ({ signal }): Promise<Blob> => {
      if (local !== null) return local
      if (client === null) throw new Error("No source.")
      const { blob } = await client.attachmentFile(key, true, signal)
      if (blob === null) throw new Error("The file has no bytes.")
      return blob
    },
    // The id names the bytes (a hash), so they never change.
    staleTime: "static",
    ...(local === null ? {} : { initialData: local }),
    retry: false,
  })
}

/** The read of a file in the thread around the caller. */
export function useFileBytes() {
  const actions = useThreadActions()
  const client = actions?.client ?? null
  const threadId = actions?.threadId ?? null
  return React.useCallback(
    (file: ViewFile) => fileBytes(client, threadId, file),
    [client, threadId],
  )
}

/**
 * Keeps the bytes of a file that this device sent, so the message shows its
 * picture in its first frame and reads nothing back.
 */
export function keepSentFile(
  queries: QueryClient,
  threadId: string,
  id: string,
  file: File,
) {
  queries.setQueryData(fileKey(threadId, id), file)
}

/** An object URL of the bytes, for as long as the caller shows them. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = React.useState<string | null>(null)
  // Before the paint, so bytes that are here show in the first frame.
  React.useLayoutEffect(() => {
    if (blob === null) return
    const next = URL.createObjectURL(blob)
    // oxlint-disable-next-line react/set-state-in-effect -- an object URL is a resource of the browser: the effect makes it and frees it as a pair, also when StrictMode runs the effect twice
    setUrl(next)
    return () => {
      URL.revokeObjectURL(next)
      setUrl(null)
    }
  }, [blob])
  return url
}

/** How long the browser gets to start a save before its URL goes. */
const SAVE_URL_MS = 60_000

/** Saves a file to this device, and says when it could not. */
export function useSaveFile() {
  const queries = useQueryClient()
  const read = useFileBytes()
  return async (file: ViewFile) => {
    try {
      const url = URL.createObjectURL(await queries.fetchQuery(read(file)))
      const link = document.createElement("a")
      link.href = url
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), SAVE_URL_MS)
    } catch {
      toast.add({ title: `${file.name} did not download. Try again.` })
    }
  }
}
