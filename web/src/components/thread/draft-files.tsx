// The files of a draft, from the pick to the reference that the message
// holds. The composer of a thread and the new thread page both use it, so
// each takes the same files by a pick, a drop or a paste.
import * as React from "react"

import { attachmentKind, sizeLabel } from "@/api/attachments"
import { PromptInputAttachment } from "@/components/ai/prompt-input"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { UnsentFile } from "@jrnxf/tiller/chat/client"
import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** A file of the draft, from the pick to its reference. */
export type DraftFile = {
  key: string
  name: string
  kind: "image" | "file"
  /** The media type. */
  type: string
  bytes: number
  /** A local URL of an image, for its thumbnail. */
  preview: string | null
  /** The reference of the source, once the upload is in. */
  ref: AttachmentRef | null
  abort: AbortController
  /** The bytes, for a put again before a send. Null: not read yet, or gone. */
  file: File | null
  /**
   * Why a file of an unsent thread is not in. `gone`: this device has its
   * bytes no more, so only a remove helps. Else a send tries it again.
   */
  problem: { text: string; gone: boolean } | null
  /**
   * The draft opened with the file. Its chip shows no upload, so it keeps its
   * size: the owner sees the file as it was.
   */
  kept?: true
}

/** The files that an unsent thread keeps on this device. */
export type FileKeep = {
  /** The files that the draft opens with. */
  files: readonly UnsentFile[]
  put(key: string, file: File): void
  /** Null: the device has it no more. Rejects when the device is silent. */
  get(key: string): Promise<File | null>
}

/** The files that a session takes, or false for none. */
export type FileLimits =
  | false
  | { kinds: readonly ("image" | "file")[]; maxBytes: number }

/**
 * A file whose last put is older than this goes up again before a send. The
 * runner keeps an unsent file 24h after its last put, so a draft that waits a
 * day still sends a file that the runner holds. A younger put needs no second
 * one: the command reaches the runner well inside the 24h.
 */
export const PUT_AGAIN_AFTER_MS = 60 * 60 * 1000

const GONE = "This file is not on this device any more."

/** Stops the upload of a file and frees its thumbnail. */
function freeFile(file: DraftFile) {
  file.abort.abort()
  if (file.preview !== null) URL.revokeObjectURL(file.preview)
}

const previewOf = (kind: DraftFile["kind"], file: File) =>
  kind === "image" ? URL.createObjectURL(file) : null

/** The text of a failed upload. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The upload did not go."
}

type Uploads = Pick<ProtocolClient, "upload">

/** The files that an unsent thread opens with, before their bytes are read. */
export const keptFiles = (keep: FileKeep | undefined): DraftFile[] =>
  (keep?.files ?? []).map((file) => ({
    ...file,
    kind: attachmentKind(file.type),
    preview: null,
    ref: null,
    abort: new AbortController(),
    file: null,
    problem: null,
    kept: true,
  }))

/**
 * The files of one draft and their uploads. With `keep`, the draft is an
 * unsent thread: its files stay on this device, and a file whose upload failed
 * stays with its reason. Without it, such a file goes.
 */
export function openDraftFiles({
  client,
  files: first,
  keep,
  onError,
  changed,
}: {
  client: Uploads
  files: readonly DraftFile[]
  keep: FileKeep | undefined
  onError: (reason: string | null) => void
  changed: (files: readonly DraftFile[]) => void
}) {
  let target = client
  let files = first
  /** The time of the last put of each file, by its key. */
  const putAt = new Map<string, number>()

  function change(next: readonly DraftFile[]) {
    files = next
    changed(files)
  }
  const set = (key: string, part: Partial<DraftFile>) =>
    change(files.map((f) => (f.key === key ? { ...f, ...part } : f)))

  function upload({ key, name, abort }: DraftFile, file: File) {
    target.upload(file, name, abort.signal).then(
      (ref) => {
        if (abort.signal.aborted) return
        putAt.set(key, Date.now())
        set(key, { ref })
      },
      (failure: unknown) => {
        // A removed file aborts its upload: that is no failure to show.
        if (abort.signal.aborted) return
        const text = reasonOf(failure)
        if (keep !== undefined) {
          set(key, { problem: { text, gone: false } })
          return
        }
        for (const f of files) if (f.key === key) freeFile(f)
        change(files.filter((f) => f.key !== key))
        onError(`${name}: ${text}`)
      },
    )
  }

  /** Starts a file of the draft from its bytes, for the client of now. */
  function restart(old: DraftFile, file: File) {
    const next: DraftFile = {
      ...old,
      file,
      preview: previewOf(old.kind, file),
      ref: null,
      abort: new AbortController(),
      problem: null,
    }
    set(old.key, next)
    upload(next, file)
  }

  /** Reads the kept bytes of a file, then starts its upload. */
  async function load(old: DraftFile) {
    if (keep === undefined) return
    const abort = new AbortController()
    set(old.key, { abort, problem: null })
    let file: File | null = null
    try {
      file = await keep.get(old.key)
    } catch (failure) {
      if (abort.signal.aborted) return
      set(old.key, { problem: { text: reasonOf(failure), gone: false } })
      return
    }
    if (abort.signal.aborted) return
    if (file === null) set(old.key, { problem: { text: GONE, gone: true } })
    else restart(old, file)
  }

  /** The files that must go up before a send. */
  function toPut(): DraftFile[] {
    const now = Date.now()
    return files.filter((f) =>
      f.ref === null
        ? f.problem !== null && !f.problem.gone
        : now - (putAt.get(f.key) ?? now) > PUT_AGAIN_AFTER_MS,
    )
  }

  return {
    list: () => files,
    /** Starts the files that the draft opened with. */
    start() {
      for (const f of files) if (f.ref === null) void load(f)
    },
    /** The page closes: the thumbnails hold memory until they are freed. */
    close() {
      for (const f of files) freeFile(f)
    },
    /**
     * The owner picked another machine. It has none of the files yet, and the
     * reference of one machine means nothing at another one.
     */
    retarget(next: Uploads) {
      if (target === next) return
      target = next
      putAt.clear()
      for (const f of files) {
        if (f.problem?.gone === true) continue
        freeFile(f)
        if (f.file === null) void load(f)
        else restart(f, f.file)
      }
    },
    add(picked: File[], limits: FileLimits) {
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
        const entry: DraftFile = {
          key: crypto.randomUUID(),
          name: file.name,
          kind,
          type: file.type,
          bytes: file.size,
          preview: previewOf(kind, file),
          ref: null,
          abort: new AbortController(),
          file,
          problem: null,
        }
        keep?.put(entry.key, file)
        change([...files, entry])
        upload(entry, file)
      }
    },
    remove(key: string) {
      for (const f of files) if (f.key === key) freeFile(f)
      putAt.delete(key)
      change(files.filter((f) => f.key !== key))
    },
    clear() {
      for (const f of files) freeFile(f)
      putAt.clear()
      change([])
    },
    old: () => toPut().length > 0,
    async putAgain(signal: AbortSignal): Promise<string | null> {
      for (const f of toPut()) {
        try {
          const file = f.file ?? (await keep?.get(f.key)) ?? null
          if (file === null) {
            set(f.key, { problem: { text: GONE, gone: true } })
            return `${f.name}: ${GONE}`
          }
          const ref = await target.upload(file, f.name, signal)
          if (f.ref !== null && ref.id !== f.ref.id) {
            return `${f.name}: the file changed on this device. Add it again.`
          }
          // The page closed: it frees no new thumbnail.
          if (signal.aborted) return null
          putAt.set(f.key, Date.now())
          if (f.ref === null) {
            const preview = f.preview ?? previewOf(f.kind, file)
            set(f.key, { ref, file, preview, problem: null })
          }
        } catch (failure: unknown) {
          return `${f.name}: ${reasonOf(failure)}`
        }
      }
      return null
    },
  }
}

const refsOf = (files: readonly DraftFile[]): AttachmentRef[] =>
  files.flatMap((f) => (f.ref === null ? [] : [f.ref]))

export type DraftFiles = {
  files: readonly DraftFile[]
  /** The references of the files that are in. */
  refs: AttachmentRef[]
  /** The same, of now: `putAgain` can bring one in before the next render. */
  refsNow(): AttachmentRef[]
  /** A file is on its way. */
  uploading: boolean
  /** This device has the bytes of a file no more, so nothing can send it. */
  gone: boolean
  /** Checks each file, and starts its upload. */
  add(picked: File[]): void
  remove(key: string): void
  /** Drops each file: the message went. */
  clear(): void
  /** True when a file must go up again before a send. */
  old(): boolean
  /**
   * Puts each old file again, and each file whose upload failed. Gives why one
   * failed, or null. The same bytes answer the same id.
   */
  putAgain(signal: AbortSignal): Promise<string | null>
}

export function useDraftFiles({
  client,
  limits,
  onError,
  keep,
}: {
  client: Uploads
  limits: FileLimits
  /**
   * Why a file did not go in. Null: a new pick clears the last reason. A
   * stable call, as the setter of a state is.
   */
  onError: (reason: string | null) => void
  /** Where an unsent thread keeps its files, from the first render. */
  keep?: FileKeep
}): DraftFiles {
  const [files, setFiles] = React.useState<readonly DraftFile[]>(() =>
    keptFiles(keep),
  )
  const [list] = React.useState(() =>
    openDraftFiles({ client, files, keep, onError, changed: setFiles }),
  )
  React.useEffect(() => {
    list.start()
    return () => list.close()
  }, [list])
  React.useEffect(() => list.retarget(client), [list, client])

  return {
    files,
    refs: refsOf(files),
    refsNow: () => refsOf(list.list()),
    uploading: files.some((f) => f.ref === null && f.problem === null),
    gone: files.some((f) => f.problem?.gone === true),
    add: (picked) => list.add(picked, limits),
    remove: list.remove,
    clear: list.clear,
    old: list.old,
    putAgain: list.putAgain,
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
      progress={f.ref === null && f.problem === null && f.kept !== true ? 0 : 1}
      note={
        f.problem === null ? (
          sizeLabel(f.bytes)
        ) : (
          // A reason is longer than a size: it takes two lines of the chip.
          <span
            title={f.problem.text}
            className="line-clamp-2 leading-tight whitespace-normal text-destructive"
          >
            {f.problem.text}
          </span>
        )
      }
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
