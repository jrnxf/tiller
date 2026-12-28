// The files of a message in a thread. The bytes come from the machine of the
// thread with its credential, so an image shows from an object URL: an <img>
// cannot send the header.

import { queryOptions, useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { MessageAttachments } from "@/components/ai/message"
import { SentAttachment } from "@/components/chat/transcript"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

export function ThreadFiles({ files }: { files: readonly AttachmentRef[] }) {
  return (
    <MessageAttachments data-slot="thread-files" className="self-end">
      {files.map((file) => (
        <ThreadFile key={file.id} file={file} />
      ))}
    </MessageAttachments>
  )
}

/** The read of one file of a thread, from its source. */
function fileQueryOptions(
  client: ProtocolClient | null,
  threadId: string | null,
  file: AttachmentRef,
) {
  return queryOptions({
    queryKey: ["protocol", "file", threadId, file.id] as const,
    queryFn: ({ signal }) => {
      if (client === null) throw new Error("No source.")
      return client.attachmentFile(file.id, file.kind === "image", signal)
    },
    enabled: client !== null,
    // The id names the bytes (a hash), so they never change.
    staleTime: "static",
    retry: false,
  })
}

function ThreadFile({ file }: { file: AttachmentRef }) {
  const actions = useThreadActions()
  const query = useQuery(
    fileQueryOptions(actions?.client ?? null, actions?.threadId ?? null, file),
  )
  // Null while it reads, on a fault, and for a file with no image.
  const blob = query.data?.blob ?? null
  const [url, setUrl] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (blob === null) return
    const next = URL.createObjectURL(blob)
    // oxlint-disable-next-line react/set-state-in-effect -- an object URL is a resource of the browser: the effect makes it and frees it as a pair, also when StrictMode runs the effect twice
    setUrl(next)
    return () => {
      URL.revokeObjectURL(next)
      setUrl(null)
    }
  }, [blob])
  return (
    <SentAttachment
      file={{
        id: file.id,
        name: file.name,
        kind: file.kind,
        bytes: file.bytes,
        ...(url === null ? {} : { preview: url }),
      }}
      parts={undefined}
    />
  )
}
