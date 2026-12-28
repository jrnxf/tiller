// The files of a draft, from the pick to the reference that the message
// holds. The composer of a thread and the new thread page both use it, so
// each takes the same files by a pick, a drop or a paste.
import * as React from "react"

import { attachmentKind, sizeLabel } from "@/api/attachments"
import { PromptInputAttachment } from "@/components/ai/prompt-input"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** A file of the draft, from the pick to its reference. */
export type DraftFile = {
  key: string
  name: string
  kind: "image" | "file"
  bytes: number
  /** A local URL of an image, for its thumbnail. */
  preview: string | null
  /** The reference of the source, once the upload is in. */
  ref: AttachmentRef | null
  abort: AbortController
  /** The bytes, for a put again before a send. */
  file: File
}

/** The files that a session takes, or false for none. */
export type FileLimits =
  | false
  | { kinds: readonly ("image" | "file")[]; maxBytes: number }

/**
 * A file whose last put is older than this goes up again before a send
 * (hub copy issue 11). The runner keeps an unsent file 24h after its last put, so a
 * draft that waits a day still sends a file that the runner holds. A younger
 * put needs no second one: the command reaches the runner well inside the 24h.
 */
export const PUT_AGAIN_AFTER_MS = 60 * 60 * 1000

/** Stops the upload of a file and frees its thumbnail. */
function freeFile(file: DraftFile) {
  file.abort.abort()
  if (file.preview !== null) URL.revokeObjectURL(file.preview)
}

/** The text of a failed upload. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The upload did not go."
}

export type DraftFiles = {
  files: readonly DraftFile[]
  /** The references of the files that are in. */
  refs: AttachmentRef[]
  /** A file is on its way. */
  uploading: boolean
  /** Checks each file, and starts its upload. */
  add(picked: File[]): void
  remove(key: string): void
  /** Drops each file: the message went. */
  clear(): void
  /** True when a file must go up again before a send. */
  old(): boolean
  /**
   * Puts each old file again. Gives why one failed, or null. The same bytes
   * answer the same id.
   */
  putAgain(signal: AbortSignal): Promise<string | null>
}

export function useDraftFiles({
  client,
  limits,
  onError,
}: {
  client: Pick<ProtocolClient, "upload">
  limits: FileLimits
  /** Why a file did not go in. Null: a new pick clears the last reason. */
  onError: (reason: string | null) => void
}): DraftFiles {
  const [files, setFiles] = React.useState<readonly DraftFile[]>([])
  // The thumbnails hold memory until they are freed: free the ones left
  // when the composer closes.
  const filesNow = React.useRef(files)
  // The time of the last put of each file, by its key: from the render
  // that shows its upload in.
  const putAt = React.useRef(new Map<string, number>())
  React.useEffect(() => {
    filesNow.current = files
    const now = Date.now()
    for (const f of files) {
      if (f.ref !== null && !putAt.current.has(f.key)) {
        putAt.current.set(f.key, now)
      }
    }
  }, [files])
  React.useEffect(
    () => () => {
      for (const f of filesNow.current) freeFile(f)
    },
    [],
  )

  /** Starts the upload of a file. */
  function put(file: File, kind: DraftFile["kind"]): DraftFile {
    const entry: DraftFile = {
      key: crypto.randomUUID(),
      name: file.name,
      kind,
      bytes: file.size,
      preview: kind === "image" ? URL.createObjectURL(file) : null,
      ref: null,
      abort: new AbortController(),
      file,
    }
    client.upload(file, file.name, entry.abort.signal).then(
      (ref) =>
        setFiles((all) =>
          all.map((f) => (f.key === entry.key ? { ...f, ref } : f)),
        ),
      (failure: unknown) => {
        // A removed file aborts its upload: that is no failure to show.
        const removed = entry.abort.signal.aborted
        freeFile(entry)
        setFiles((all) => all.filter((f) => f.key !== entry.key))
        if (!removed) onError(`${file.name}: ${reasonOf(failure)}`)
      },
    )
    return entry
  }

  // The owner picked another machine. It has none of the files yet, and the
  // reference of one machine means nothing at another one.
  const target = React.useRef(client)
  React.useEffect(() => {
    if (target.current === client) return
    target.current = client
    for (const f of filesNow.current) freeFile(f)
    putAt.current.clear()
    setFiles(filesNow.current.map((f) => put(f.file, f.kind)))
  })

  function add(picked: File[]) {
    if (picked.length === 0) return
    if (limits === false) {
      onError("This agent takes no files.")
      return
    }
    onError(null)
    for (const file of picked) {
      const kind = attachmentKind(file.type)
      if (!limits.kinds.includes(kind)) {
        onError(`${file.name}: this thread takes no ${kind}s.`)
        continue
      }
      if (file.size > limits.maxBytes) {
        onError(
          `${file.name} is ${sizeLabel(file.size)}. The limit is ${sizeLabel(limits.maxBytes)}.`,
        )
        continue
      }
      const entry = put(file, kind)
      setFiles((all) => [...all, entry])
    }
  }

  function oldFiles(): DraftFile[] {
    const now = Date.now()
    return files.filter(
      (f) =>
        f.ref !== null &&
        now - (putAt.current.get(f.key) ?? now) > PUT_AGAIN_AFTER_MS,
    )
  }

  return {
    files,
    refs: files.flatMap((f) => (f.ref === null ? [] : [f.ref])),
    uploading: files.some((f) => f.ref === null),
    add,
    remove(key) {
      const file = files.find((f) => f.key === key)
      if (file !== undefined) freeFile(file)
      putAt.current.delete(key)
      setFiles((all) => all.filter((f) => f.key !== key))
    },
    clear() {
      for (const f of files) freeFile(f)
      putAt.current.clear()
      setFiles([])
    },
    old: () => oldFiles().length > 0,
    async putAgain(signal) {
      for (const f of oldFiles()) {
        try {
          const ref = await client.upload(f.file, f.name, signal)
          if (ref.id !== f.ref?.id) {
            return `${f.name}: the file changed on this device. Add it again.`
          }
          putAt.current.set(f.key, Date.now())
        } catch (failure: unknown) {
          return `${f.name}: ${reasonOf(failure)}`
        }
      }
      return null
    },
  }
}

/** The row of files over the field, each with its remove button. */
export function DraftFileRow({
  files,
  onRemove,
}: {
  files: readonly DraftFile[]
  onRemove: (key: string) => void
}) {
  return files.map((f) => (
    <PromptInputAttachment
      key={f.key}
      name={f.name}
      url={f.preview}
      progress={f.ref === null ? 0 : 1}
      note={sizeLabel(f.bytes)}
      onRemove={() => onRemove(f.key)}
    />
  ))
}

/**
 * The error of a message over the entry limit, with "Send as a file" when
 * its words can go as one (protocol issue 15).
 */
export function LargeDraftError({
  large,
  pending,
  onSendAsFile,
}: {
  large: { message: string; asFile: boolean }
  pending: boolean
  onSendAsFile: () => void
}) {
  return (
    <>
      <span>{large.message}</span>
      {large.asFile && (
        <span className="text-foreground">
          <Button
            data-slot="send-as-file"
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={onSendAsFile}
          >
            Send as a file
          </Button>
        </span>
      )}
    </>
  )
}

/** A plan limit of the provider that is close or reached, under the field. */
export function PlanLimitLine({
  limit,
}: {
  limit: { text: string; reached: boolean }
}) {
  return (
    <p
      data-slot="composer-limit"
      className={cn(
        "px-3 text-xs text-muted-foreground num",
        limit.reached && "text-attn",
      )}
    >
      {limit.text}
    </p>
  )
}
