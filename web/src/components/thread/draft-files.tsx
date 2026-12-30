// The files of a draft, from the pick to the reference that the message
// holds. The composer of a thread and the new thread page both use it, so
// each takes the same files by a pick, a drop or a paste. An image or a video
// is a tile over the field. Each file is a name in the text too.
import {
  commandFirst,
  fileLink,
  mapFileLinks,
  messageParts,
  plainFiles,
} from "@jrnxf/tiller/chat/protocol"
import { PlayIcon, RotateCwIcon, XIcon } from "lucide-react"
import * as React from "react"

import {
  attachmentKind,
  isMedia,
  sizeLabel,
  uniqueName,
} from "@/api/attachments"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { AttachmentRef } from "@jrnxf/tiller/chat/protocol"

import type { ViewFile } from "./file-bytes"
import type { ProtocolClient } from "@/api/protocol-client"

/** A file of the draft, from the pick to its reference. */
export type DraftFile = {
  /** Its id in the text of the draft, until the upload gives the real one. */
  key: string
  /** A name that no other file of the draft has. */
  name: string
  kind: "image" | "file"
  bytes: number
  /** A local URL of an image or a video, for its tile. */
  preview: string | null
  /** The reference of the source, once the upload is in. */
  ref: AttachmentRef | null
  /** Why the upload failed. The file stays, for a retry. */
  failed: string | null
  abort: AbortController
  /** The bytes, for a put again before a send. */
  file: File
  /** Removed from the draft. An undo in the field brings it back. */
  out: boolean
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

/** Stops the upload of a file and frees its preview. */
function freeFile(file: DraftFile) {
  file.abort.abort()
  if (file.preview !== null) URL.revokeObjectURL(file.preview)
}

const previewOf = (
  file: { name: string; kind: "image" | "file" },
  blob: Blob,
) => (isMedia(file) ? URL.createObjectURL(blob) : null)

/** The text of a failed upload. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The upload did not go."
}

/** True for a text that names files and says nothing. */
function namesOnly(text: string): boolean {
  return messageParts(text).every((part) =>
    typeof part === "string" ? part.trim() === "" : "file" in part,
  )
}

/**
 * The text of a draft for its store. The store keeps no file, so a name
 * stays as a plain word of its sentence, and a draft of names alone is empty.
 */
export function storedText(text: string): string {
  return namesOnly(text) ? "" : plainFiles(text)
}

/** The file for the viewer, from the bytes on this device. */
export const draftViewFile = (file: DraftFile): ViewFile => ({
  key: file.key,
  name: file.name,
  kind: file.kind,
  bytes: file.bytes,
  local: file.file,
})

export type DraftFiles = {
  files: readonly DraftFile[]
  /** The references of the files that are in. */
  refs: AttachmentRef[]
  /** Why the files hold Send, or null. */
  hold: string | null
  /** Checks each file, and starts its upload. Gives the files that went in. */
  add(picked: File[]): DraftFile[]
  remove(key: string): void
  retry(key: string): void
  /** A file of the draft by its key, also one that an undo can bring back. */
  find(key: string): DraftFile | undefined
  /**
   * The names that left the text, and the ones that came back. A file with no
   * tile goes and comes back with its name.
   */
  named(change: { gone: readonly string[]; back: readonly string[] }): void
  /** The text for the message: each name holds the id of its file. */
  message(text: string): string
  /** Puts the files of a message back, and gives its text for the field. */
  restore(files: readonly DraftFile[], text: string): string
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
  const [all, setAll] = React.useState<readonly DraftFile[]>([])
  // The files of now, for an answer of an upload and for the field, which
  // both come between two renders.
  const allNow = React.useRef(all)
  const files = React.useMemo(() => all.filter((f) => !f.out), [all])
  // The time of the last put of each file, by its key.
  const putAt = React.useRef(new Map<string, number>())
  // The previews hold memory until they are freed: free the ones left when
  // the composer closes.
  React.useEffect(
    () => () => {
      for (const f of allNow.current) freeFile(f)
    },
    [],
  )

  function change(next: (all: readonly DraftFile[]) => readonly DraftFile[]) {
    allNow.current = next(allNow.current)
    setAll(allNow.current)
  }

  /** Starts the upload of a file that is in the list, from its start. */
  function start(key: string) {
    const file = allNow.current.find((f) => f.key === key)
    if (file === undefined) return
    file.abort.abort()
    const abort = new AbortController()
    const set = (next: Partial<DraftFile>) =>
      change((all) => all.map((f) => (f.key === key ? { ...f, ...next } : f)))
    set({ abort, ref: null, failed: null })
    client.upload(file.file, file.name, abort.signal).then(
      (ref) => {
        if (abort.signal.aborted) return
        putAt.current.set(key, Date.now())
        set({ ref })
      },
      (failure: unknown) => {
        // A removed file aborts its upload: that is no failure to show.
        if (abort.signal.aborted) return
        const failed = reasonOf(failure)
        set({ failed })
        onError(`${file.name}: ${failed}`)
      },
    )
  }

  // The owner picked another machine. It has none of the files yet, and the
  // reference of one machine means nothing at another one.
  const target = React.useRef(client)
  React.useEffect(() => {
    if (target.current === client) return
    target.current = client
    for (const f of allNow.current) {
      if (!f.out) start(f.key)
    }
    change((all) => all.map((f) => (f.out ? { ...f, ref: null } : f)))
  })

  /** Takes files out of the draft. Their entries stay, for an undo. */
  function takeOut(keys: readonly string[]) {
    const left = allNow.current.filter((f) => !f.out && keys.includes(f.key))
    if (left.length === 0) return
    for (const f of left) if (f.ref === null) f.abort.abort()
    // Its reason goes with it.
    if (left.some((f) => f.failed !== null)) onError(null)
    change((all) =>
      all.map((f) => (left.includes(f) ? { ...f, out: true } : f)),
    )
  }

  function oldFiles(): DraftFile[] {
    const now = Date.now()
    return files.filter(
      (f) =>
        f.ref !== null &&
        now - (putAt.current.get(f.key) ?? now) > PUT_AGAIN_AFTER_MS,
    )
  }

  const failed = files.find((f) => f.failed !== null)
  return {
    files,
    refs: files.flatMap((f) => (f.ref === null ? [] : [f.ref])),
    hold:
      failed !== undefined
        ? `${failed.name} did not upload. Retry it or remove it.`
        : files.some((f) => f.ref === null)
          ? "Wait for the files to upload."
          : null,
    add(picked) {
      if (picked.length === 0) return []
      if (limits === false) {
        onError("This agent takes no files.")
        return []
      }
      onError(null)
      const added: string[] = []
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
        const key = crypto.randomUUID()
        // Two pasted images are both `image.png`. The text names each file,
        // so each one gets its own name.
        const name = uniqueName(
          file.name,
          allNow.current.flatMap((f) => (f.out ? [] : [f.name])),
        )
        change((all) => [
          ...all,
          {
            key,
            name,
            kind,
            bytes: file.size,
            preview: previewOf({ name, kind }, file),
            ref: null,
            failed: null,
            abort: new AbortController(),
            file,
            out: false,
          },
        ])
        added.push(key)
        start(key)
      }
      return allNow.current.filter((f) => added.includes(f.key))
    },
    remove: (key) => takeOut([key]),
    retry(key) {
      onError(null)
      start(key)
    },
    find: (key) => allNow.current.find((f) => f.key === key),
    named({ gone, back }) {
      takeOut(
        gone.filter((key) => {
          const file = allNow.current.find((f) => f.key === key)
          return file !== undefined && !isMedia(file)
        }),
      )
      const returned = allNow.current.filter(
        (f) => f.out && back.includes(f.key),
      )
      if (returned.length === 0) return
      change((all) =>
        all.map((f) => (returned.includes(f) ? { ...f, out: false } : f)),
      )
      for (const f of returned) if (f.ref === null) start(f.key)
    },
    message(text) {
      const next = mapFileLinks(text, ({ file: key, name }) => {
        const file = files.find((f) => f.key === key)
        return file === undefined || file.ref === null
          ? name
          : fileLink({ file: file.ref.id, name: file.name })
      })
      // The files show the names already.
      return namesOnly(next) ? "" : commandFirst(next)
    },
    restore(sent, text) {
      // A file that came since can have the same name.
      const taken = allNow.current.flatMap((f) => (f.out ? [] : [f.name]))
      const back = sent.map((f) => {
        const name = uniqueName(f.name, taken)
        taken.push(name)
        return {
          ...f,
          name,
          ref: f.ref === null ? null : { ...f.ref, name },
          preview: previewOf(f, f.file),
          out: false,
        }
      })
      change((all) => [...all, ...back])
      const named = new Set<string>()
      const words = mapFileLinks(text, ({ file: id, name }) => {
        const file =
          back.find((f, i) => f.ref?.id === id && sent[i]?.name === name) ??
          back.find((f) => f.ref?.id === id)
        if (file === undefined) return name
        named.add(file.key)
        return fileLink({ file: file.key, name: file.name })
      })
      // A file with no tile shows only by its name.
      const names = back
        .filter((f) => !isMedia(f) && !named.has(f.key))
        .map((f) => fileLink({ file: f.key, name: f.name }))
      return [...names, words].filter((part) => part !== "").join(" ")
    },
    clear() {
      for (const f of allNow.current) freeFile(f)
      change(() => [])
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

const TILE_BUTTON =
  "absolute flex size-5.5 cursor-pointer items-center justify-center rounded-md text-white outline-none focus-visible:ring-2 focus-visible:ring-white pointer-coarse:size-7 [&_svg]:size-3.5"

/** The picture of an image, or the first frame of a video. */
export function Thumbnail({
  file,
  url,
  className,
  onError,
}: {
  file: { name: string; kind: "image" | "file" }
  url: string
  className?: string
  onError?: () => void
}) {
  if (file.kind === "image") {
    return <img src={url} alt="" onError={onError} className={className} />
  }
  return (
    <>
      <video
        // The fragment makes Safari draw a frame before the first play.
        src={`${url}#t=0.1`}
        muted
        playsInline
        preload="metadata"
        tabIndex={-1}
        aria-hidden
        onError={onError}
        className={className}
      />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 text-white">
        <PlayIcon aria-hidden className="size-4.5 fill-current" />
      </span>
    </>
  )
}

/** The images and the videos over the field, each with its remove button. */
export function DraftFileTiles({
  files,
  onOpen,
  onRetry,
  onRemove,
}: {
  files: readonly DraftFile[]
  onOpen: (file: DraftFile) => void
  onRetry: (key: string) => void
  onRemove: (key: string) => void
}) {
  return files.filter(isMedia).map((f) => {
    const uploading = f.ref === null && f.failed === null
    return (
      <div
        key={f.key}
        data-slot="draft-file-tile"
        className={cn(
          "relative size-16 shrink-0 overflow-hidden rounded-lg border border-input bg-muted",
          f.failed !== null && "border-destructive",
        )}
      >
        <button
          type="button"
          aria-label={`Open ${f.name}`}
          title={f.name}
          onClick={() => onOpen(f)}
          className="relative block size-full cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {f.preview !== null && (
            <Thumbnail
              file={f}
              url={f.preview}
              className={cn(
                "size-full object-cover transition-opacity",
                f.ref === null && "opacity-55",
                // A short upload shows no change.
                uploading && "delay-300",
              )}
            />
          )}
        </button>
        {uploading && (
          <span
            role="status"
            aria-label={`${f.name} uploads`}
            className="pointer-events-none absolute bottom-1 left-1 flex size-5.5 animate-in items-center justify-center rounded-md bg-black/70 text-white delay-300 fade-in-0 fill-mode-both"
          >
            <Spinner className="size-3" />
          </span>
        )}
        {f.failed !== null && (
          <button
            type="button"
            aria-label={`Retry the upload of ${f.name}`}
            title={f.failed}
            onClick={() => onRetry(f.key)}
            className={cn(TILE_BUTTON, "bottom-1 left-1 bg-destructive")}
          >
            <RotateCwIcon />
          </button>
        )}
        <button
          type="button"
          aria-label={`Remove ${f.name}`}
          onClick={() => onRemove(f.key)}
          className={cn(
            TILE_BUTTON,
            "top-1 right-1 bg-black/70 ring-1 ring-white/20 ring-inset hover:bg-black/90",
          )}
        >
          <XIcon />
        </button>
      </div>
    )
  })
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
