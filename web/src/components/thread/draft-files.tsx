// The files of a draft, from the pick to the reference that the message
// holds. The composer of a thread and the new thread page both use it, so
// each takes the same files by a pick, a drop or a paste. An image or a video
// is a tile over the field. Each file is a name in the text too.
import {
  commandFirst,
  fileLink,
  filesOutOfText,
  mapFileLinks,
  messageParts,
  plainFiles,
} from "@jrnxf/tiller/chat/protocol"
import { CircleAlertIcon, PlayIcon, RotateCwIcon, XIcon } from "lucide-react"
import * as React from "react"

import {
  attachmentKind,
  isMedia,
  playable,
  sizeLabel,
  uniqueName,
} from "@/api/attachments"
import { ProtocolError } from "@/api/protocol-client"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { UnsentFields, UnsentFile } from "@jrnxf/tiller/chat/client"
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
  /** The media type. */
  type: string
  bytes: number
  /** A local URL of an image or a video, for its tile. */
  preview: string | null
  /** The reference of the source, once the upload is in. */
  ref: AttachmentRef | null
  abort: AbortController
  /** The bytes, for a put again before a send. Null: not read yet, or gone. */
  file: File | null
  /**
   * Why the file is not in. It stays, for a retry. `gone`: this device has
   * its bytes no more, so only a remove helps.
   */
  problem: { text: string; gone: boolean } | null
  /**
   * The draft opened with the file. It shows no upload: the owner sees the
   * file as it was.
   */
  kept: boolean
  /** Removed from the draft. An undo in the field brings it back. */
  out: boolean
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
const DROPPED = "The machine does not have this file any more."

/** Stops the upload of a file and frees its preview. */
function freeFile(file: DraftFile) {
  file.abort.abort()
  if (file.preview !== null) URL.revokeObjectURL(file.preview)
}

const previewOf = (
  file: { name: string; kind: "image" | "file" },
  blob: Blob,
) => (isMedia(file) ? URL.createObjectURL(blob) : null)

/** What a tile and a name show of the way of the file to the machine. */
export function stateOf({
  ref,
  problem,
  kept,
}: DraftFile): "in" | "uploading" | "failed" | "gone" {
  if (problem !== null) return problem.gone ? "gone" : "failed"
  return ref === null && !kept ? "uploading" : "in"
}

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

/**
 * The text that an unsent thread opens with. Its files can differ from its
 * names, as when two windows changed it: a file that has no tile gets a name,
 * and the name of a file that it holds no more is a plain word.
 */
export function openingText({ text, files }: UnsentFields): string {
  const known = new Set(files.map((file) => file.key))
  const words = mapFileLinks(text, (link) =>
    known.has(link.file) ? fileLink(link) : link.name,
  )
  const lost = filesOutOfText(
    text,
    files
      .filter(
        ({ name, type }) => !isMedia({ name, kind: attachmentKind(type) }),
      )
      .map(({ key, name }) => ({ id: key, name })),
  )
  return [words, ...lost.map(({ id, name }) => fileLink({ file: id, name }))]
    .filter((part) => part !== "")
    .join(" ")
}

/** The file for the viewer, from the bytes on this device. */
export const draftViewFile = (file: DraftFile): ViewFile => ({
  // The machine has the bytes of a file of a sent message.
  key: file.file === null && file.ref !== null ? file.ref.id : file.key,
  name: file.name,
  kind: file.kind,
  bytes: file.bytes,
  local: file.file,
})

type Uploads = Pick<ProtocolClient, "upload">

/**
 * Reads a file that the machine has. Without `bytes` it only asks whether the
 * machine has it, and gives null.
 */
type ReadSent = (ref: AttachmentRef, bytes: boolean) => Promise<Blob | null>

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
    out: false,
  }))

/**
 * The files of one draft and their uploads. A file whose upload failed stays
 * with its reason. With `keep`, the draft is an unsent thread: its files stay
 * on this device, and a send tries a failed one again.
 */
export function openDraftFiles({
  client,
  files: first,
  keep,
  readSent,
  onError,
  changed,
}: {
  client: Uploads
  files: readonly DraftFile[]
  keep: FileKeep | undefined
  readSent?: ReadSent | undefined
  onError: (reason: string | null) => void
  changed: (files: readonly DraftFile[]) => void
}) {
  let target = client
  /** Each file, also one that is out and that an undo can bring back. */
  let all = first
  /** The time of the last put of each file, by its key. */
  const putAt = new Map<string, number>()

  const list = () => all.filter((f) => !f.out)
  const find = (key: string) => all.find((f) => f.key === key)
  function change(next: readonly DraftFile[]) {
    all = next
    changed(list())
  }
  const set = (key: string, part: Partial<DraftFile>) =>
    change(all.map((f) => (f.key === key ? { ...f, ...part } : f)))

  /** Starts the upload of a file from its bytes, for the client of now. */
  function upload(key: string, file: File) {
    const old = find(key)
    if (old === undefined) return
    old.abort.abort()
    const abort = new AbortController()
    const preview = old.preview ?? previewOf(old, file)
    set(key, { abort, file, preview, ref: null, problem: null })
    target.upload(file, old.name, abort.signal).then(
      (ref) => {
        if (abort.signal.aborted) return
        putAt.set(key, Date.now())
        set(key, { ref })
      },
      (failure: unknown) => {
        // A removed file aborts its upload: that is no failure to show.
        if (abort.signal.aborted) return
        const text = reasonOf(failure)
        set(key, { problem: { text, gone: false } })
        // The page of an unsent thread reads the reason from the file.
        if (keep === undefined) onError(`${old.name}: ${text}`)
      },
    )
  }

  /** Reads the kept bytes of a file if it must, then starts its upload. */
  async function start(key: string) {
    const old = find(key)
    if (old === undefined) return
    if (old.file !== null) {
      upload(key, old.file)
      return
    }
    if (keep === undefined) return
    old.abort.abort()
    const abort = new AbortController()
    set(key, { abort, ref: null, problem: null })
    let file: File | null = null
    try {
      file = await keep.get(key)
    } catch (failure) {
      if (abort.signal.aborted) return
      set(key, { problem: { text: reasonOf(failure), gone: false } })
      return
    }
    if (abort.signal.aborted) return
    if (file === null) set(key, { problem: { text: GONE, gone: true } })
    else upload(key, file)
  }

  /** Says why the bytes of a sent file did not come. */
  function lost(key: string, failure: unknown): string {
    const gone = failure instanceof ProtocolError && failure.status === 404
    if (gone) set(key, { problem: { text: DROPPED, gone } })
    return gone ? DROPPED : reasonOf(failure)
  }

  /** Reads what a file of a sent message needs to show in the draft. */
  async function look(key: string) {
    const file = find(key)
    if (file === undefined || file.ref === null || readSent === undefined) {
      return
    }
    try {
      const blob = await readSent(file.ref, isMedia(file))
      const now = find(key)
      if (now === undefined || blob === null) return
      const bytes = fileOf(blob, now.name)
      set(key, { file: bytes, preview: now.preview ?? previewOf(now, bytes) })
    } catch (failure) {
      if (find(key) === undefined) return
      // A read that failed for another reason goes again before the send.
      const text = lost(key, failure)
      if (text === DROPPED) onError(`${file.name}: ${text}`)
    }
  }

  function restore(sent: readonly DraftFile[], text: string): string {
    // A file that came since can have the same name.
    const taken = list().map((f) => f.name)
    const back = sent.map((f) => {
      const name = uniqueName(f.name, taken)
      taken.push(name)
      return {
        ...f,
        name,
        ref: f.ref === null ? null : { ...f.ref, name },
        preview: f.file === null ? null : previewOf(f, f.file),
        out: false,
      }
    })
    change([...all, ...back])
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
  }

  /** Takes files out of the draft. Their entries stay, for an undo. */
  function takeOut(keys: readonly string[]) {
    const left = list().filter((f) => keys.includes(f.key))
    if (left.length === 0) return
    for (const f of left) if (f.ref === null) f.abort.abort()
    // Its reason goes with it.
    if (left.some((f) => f.problem !== null)) onError(null)
    change(all.map((f) => (left.includes(f) ? { ...f, out: true } : f)))
  }

  /** The bytes of a file of a sent message, from the machine. */
  async function sentBytes({ ref, name }: DraftFile): Promise<File | null> {
    const blob = ref === null ? null : ((await readSent?.(ref, true)) ?? null)
    return blob === null ? null : fileOf(blob, name)
  }

  /** The files that must go up before a send. */
  function toPut(): DraftFile[] {
    const now = Date.now()
    return list().filter((f) =>
      f.ref === null
        ? f.problem !== null && !f.problem.gone
        : now - (putAt.get(f.key) ?? now) > PUT_AGAIN_AFTER_MS,
    )
  }

  return {
    list,
    find,
    /** Starts the files that the draft opened with. */
    start() {
      for (const f of list()) if (f.ref === null) void start(f.key)
    },
    /** The page closes: the previews hold memory until they are freed. */
    close() {
      for (const f of all) freeFile(f)
    },
    /**
     * The owner picked another machine. It has none of the files yet, and the
     * reference of one machine means nothing at another one.
     */
    retarget(next: Uploads) {
      if (target === next) return
      target = next
      putAt.clear()
      for (const f of all) {
        if (f.out) set(f.key, { ref: null })
        else if (f.problem?.gone !== true) void start(f.key)
      }
    },
    /** Gives the files that went in. */
    add(picked: File[], limits: FileLimits): DraftFile[] {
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
        const entry: DraftFile = {
          key,
          // Two pasted images are both `image.png`. The text names each file,
          // so each one gets its own name.
          name: uniqueName(
            file.name,
            list().map((f) => f.name),
          ),
          kind,
          type: file.type,
          bytes: file.size,
          preview: null,
          ref: null,
          abort: new AbortController(),
          file,
          problem: null,
          kept: false,
          out: false,
        }
        keep?.put(key, file)
        all = [...all, entry]
        added.push(key)
        upload(key, file)
      }
      return all.filter((f) => added.includes(f.key))
    },
    remove: (key: string) => takeOut([key]),
    retry(key: string) {
      onError(null)
      set(key, { kept: false })
      void start(key)
    },
    named({ gone, back }: NamesChange) {
      takeOut(
        gone.filter((key) => {
          const file = find(key)
          return file !== undefined && !isMedia(file)
        }),
      )
      const returned = all.filter((f) => f.out && back.includes(f.key))
      if (returned.length === 0) return
      change(all.map((f) => (returned.includes(f) ? { ...f, out: false } : f)))
      for (const f of returned) {
        // The device drops the bytes of a file that no draft names.
        if (f.file !== null) keep?.put(f.key, f.file)
        if (f.ref === null && f.problem?.gone !== true) void start(f.key)
      }
    },
    message(text: string): string {
      const next = mapFileLinks(text, ({ file: key, name }) => {
        const file = list().find((f) => f.key === key)
        return file === undefined || file.ref === null
          ? name
          : fileLink({ file: file.ref.id, name: file.name })
      })
      // The files show the names already.
      return namesOnly(next) ? "" : commandFirst(next)
    },
    restore,
    restoreSent(
      sent: readonly AttachmentRef[],
      text: string,
      at: number | null,
    ): string {
      const files = sent.map((ref) => sentFile(ref))
      const words = restore(files, text)
      for (const { key } of files) {
        if (at !== null) putAt.set(key, at)
        void look(key)
      }
      return words
    },
    clear() {
      for (const f of all) freeFile(f)
      putAt.clear()
      change([])
    },
    old: () => toPut().length > 0,
    async putAgain(signal: AbortSignal): Promise<string | null> {
      for (const f of toPut()) {
        try {
          const file =
            f.file ?? (await keep?.get(f.key)) ?? (await sentBytes(f))
          if (file === null) {
            set(f.key, { problem: { text: GONE, gone: true } })
            return `${f.name}: ${GONE}`
          }
          const ref = await target.upload(file, f.name, signal)
          if (f.ref !== null && ref.id !== f.ref.id) {
            return `${f.name}: the file changed on this device. Add it again.`
          }
          // The page closed: it frees no new preview.
          if (signal.aborted) return null
          putAt.set(f.key, Date.now())
          if (f.ref === null) {
            const preview = f.preview ?? previewOf(f, file)
            set(f.key, { ref, file, preview, problem: null })
          }
        } catch (failure: unknown) {
          return `${f.name}: ${lost(f.key, failure)}`
        }
      }
      return null
    },
  }
}

const refsOf = (files: readonly DraftFile[]): AttachmentRef[] =>
  files.flatMap((f) => (f.ref === null ? [] : [f.ref]))

/** Why the files hold Send, or null. `again`: a send tries a failed one. */
function holdOf(files: readonly DraftFile[], again: boolean): string | null {
  const gone = files.find((f) => f.problem?.gone === true)
  if (gone !== undefined) {
    return `${gone.name}: ${gone.problem?.text ?? GONE} Remove it.`
  }
  const failed = files.find((f) => f.problem !== null)
  if (failed !== undefined && !again) {
    return `${failed.name} did not upload. Retry it or remove it.`
  }
  return files.some((f) => f.ref === null && f.problem === null)
    ? "Wait for the files to upload."
    : null
}

/** The first file that is not in, with its reason, or null. */
function problemOf(files: readonly DraftFile[]): string | null {
  const file = files.find((f) => f.problem !== null)
  return file?.problem ? `${file.name}: ${file.problem.text}` : null
}

const fileOf = (blob: Blob, name: string) =>
  new File([playable(blob, name)], name, { type: playable(blob, name).type })

/** A file of a sent message, as a file of the draft. */
const sentFile = (ref: AttachmentRef): DraftFile => ({
  key: crypto.randomUUID(),
  name: ref.name,
  kind: ref.kind,
  type: "",
  bytes: ref.bytes,
  preview: null,
  ref,
  abort: new AbortController(),
  file: null,
  problem: null,
  kept: true,
  out: false,
})

/** The names that left the text of the draft, and the ones that came back. */
type NamesChange = { gone: readonly string[]; back: readonly string[] }

export type DraftFiles = {
  files: readonly DraftFile[]
  /** The references of the files that are in. */
  refs: AttachmentRef[]
  /** The files of now: `putAgain` can bring one in before the next render. */
  filesNow(): readonly DraftFile[]
  /** The same, as references. */
  refsNow(): AttachmentRef[]
  /** Why the files hold Send, or null. */
  hold: string | null
  /** The reason of the first file that is not in, or null. */
  problem: string | null
  /** Checks each file, and starts its upload. Gives the files that went in. */
  add(picked: File[]): DraftFile[]
  remove(key: string): void
  retry(key: string): void
  /** A file of the draft by its key, also one that an undo can bring back. */
  find(key: string): DraftFile | undefined
  /** A file with no tile goes and comes back with its name. */
  named(change: NamesChange): void
  /** The text for the message: each name holds the id of its file, of now. */
  message(text: string): string
  /** Puts the files of a message back, and gives its text for the field. */
  restore(files: readonly DraftFile[], text: string): string
  /**
   * The same for a message that the machine has. `at`: when it left, as the
   * machine drops a file that no message holds. Null: the log holds the files.
   */
  restoreSent(
    files: readonly AttachmentRef[],
    text: string,
    at: number | null,
  ): string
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
  readSent,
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
  /** Reads a file of a sent message, from the first render. */
  readSent?: ReadSent
}): DraftFiles {
  const [files, setFiles] = React.useState<readonly DraftFile[]>(() =>
    keptFiles(keep),
  )
  const [list] = React.useState(() =>
    openDraftFiles({
      client,
      files,
      keep,
      readSent,
      onError,
      changed: setFiles,
    }),
  )
  React.useEffect(() => {
    list.start()
    return () => list.close()
  }, [list])
  React.useEffect(() => list.retarget(client), [list, client])

  return {
    files,
    refs: refsOf(files),
    filesNow: list.list,
    refsNow: () => refsOf(list.list()),
    hold: holdOf(files, keep !== undefined),
    problem: problemOf(files),
    add: (picked) => list.add(picked, limits),
    remove: list.remove,
    retry: list.retry,
    find: list.find,
    named: list.named,
    message: list.message,
    restore: list.restore,
    restoreSent: list.restoreSent,
    clear: list.clear,
    old: list.old,
    putAgain: list.putAgain,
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
    const state = stateOf(f)
    const uploading = state === "uploading"
    return (
      <div
        key={f.key}
        data-slot="draft-file-tile"
        className={cn(
          "relative size-16 shrink-0 overflow-hidden rounded-lg border border-input bg-muted",
          f.problem !== null && "border-destructive",
        )}
      >
        <button
          type="button"
          aria-label={`Open ${f.name}`}
          title={f.name}
          aria-disabled={state === "gone"}
          onClick={() => {
            if (state !== "gone") onOpen(f)
          }}
          className="relative block size-full cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:cursor-default"
        >
          {f.preview !== null && (
            <Thumbnail
              file={f}
              url={f.preview}
              className={cn(
                "size-full object-cover transition-opacity",
                state !== "in" && "opacity-55",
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
        {state === "gone" && (
          <span
            role="img"
            aria-label={f.problem?.text}
            title={f.problem?.text}
            className={cn(TILE_BUTTON, "bottom-1 left-1 bg-destructive")}
          >
            <CircleAlertIcon />
          </span>
        )}
        {state === "failed" && (
          <button
            type="button"
            aria-label={`Retry the upload of ${f.name}`}
            title={f.problem?.text}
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
