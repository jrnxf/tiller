// The prompt of a query in streaming input mode: a queue of user messages
// that stays open until the driver closes it. The SDK reads it as an async
// iterable, and the Claude Code process exits when it ends.
//
// The content of each user message with files (runner spec 5.9): an image
// that fits the API goes as a base64 block before the text, and each other
// file as an `Attached:` line with the path of its copy. A PDF goes by its
// path too (the reversible pick of the second round, item 2): the Read tool
// reads the pages that the agent needs.

import {
  formatBytes,
  imageBlock,
  messageContent,
  quotedLine,
  type ImageBlock,
  type UserContent,
} from "@jrnxf/tiller/chat/server"

import type {
  SDKMessage,
  SDKUserMessageReplay,
} from "@anthropic-ai/claude-agent-sdk"

import type { DriverDraft, DriverFile } from "../../queue/types"

/** Claude Code took this user message into a turn. */
export function isReadBack(
  message: SDKMessage,
): message is SDKUserMessageReplay {
  return (
    message.type === "user" &&
    "isReplay" in message &&
    message.isReplay === true
  )
}

/**
 * The user message that this frame says Claude Code took, or undefined. A
 * `/clear` clears before its own read-back, so the reset frame is the first
 * that names it (measured on claude 2.1.332).
 */
export function readMessageOf(message: SDKMessage): string | undefined {
  if (isReadBack(message)) return message.uuid
  return message.type === "conversation_reset"
    ? message.user_message_uuid
    : undefined
}

export type Input<T> = {
  push(item: T): boolean
  close(): void
  readonly open: boolean
  readonly iterable: AsyncIterable<T>
}

export function makeInput<T>(): Input<T> {
  const items: T[] = []
  let open = true
  let wake: (() => void) | null = null

  async function* read(): AsyncGenerator<T> {
    while (true) {
      const item = items.shift()
      if (item !== undefined) {
        yield item
        continue
      }
      if (!open) return
      await new Promise<void>((resolve) => (wake = resolve))
    }
  }

  const notify = () => {
    const resolve = wake
    wake = null
    resolve?.()
  }

  return {
    push(item) {
      if (!open) return false
      items.push(item)
      notify()
      return true
    },
    close() {
      open = false
      notify()
    },
    get open() {
      return open
    },
    iterable: { [Symbol.asyncIterator]: read },
  }
}

const MIB = 1024 * 1024

/**
 * What goes to the API as an image block (Claude API docs, "Vision", read
 * on 2026-12-22). Each other image goes as a path line, so a turn never
 * fails on its size.
 */
export const imageBlockLimits = {
  /**
   * One image: about 6.7 MiB of base64, under the 10 MB of base64 that the
   * API takes.
   */
  bytes: 5 * MIB,
  /** Each side of one image: the most that the API takes. */
  pixels: 8000,
  /**
   * Over 20 image blocks in one request, the API takes a smaller size a
   * side, which it names only in its error (it advises 3,000 px or less).
   */
  blocks: 20,
  /**
   * The images of one message: about 21.3 MiB of base64. One request of
   * the Messages API takes up to 128 MB, and it holds the earlier messages
   * of the session too. The host limits the files of a whole chat. The
   * runner limits each message, so this keeps a message far under it.
   */
  messageBytes: 16 * MIB,
} as const

type ImageMediaType = ImageBlock["source"]["media_type"]

const imageMediaTypes: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] satisfies ImageMediaType[]

function isImageMediaType(value: string | undefined): value is ImageMediaType {
  return value !== undefined && imageMediaTypes.includes(value)
}

/**
 * The line of a file that the agent reads from its path. The name and the
 * path go as JSON strings: a space, as in `Application Support`, stays in
 * one path, and a name cannot end its quotes or start a second line. A
 * file with no copy goes with no path, and with the reason.
 */
export function attachedLine(file: DriverFile): string {
  const head = `Attached: ${quotedLine(file.name)} (${formatBytes(file.bytes)})`
  if (file.path !== null) return `${head} at ${quotedLine(file.path)}`
  return file.noCopy === "blocked"
    ? `${head} has no copy: a file or a link is where its folder goes.`
    : `${head} has no copy: the runner could not make one.`
}

/** Whether a file can go as an image block, from its row. */
function fitsBlock(file: DriverFile): file is DriverFile & {
  mediaType: ImageMediaType
} {
  return (
    file.kind === "image" &&
    isImageMediaType(file.mediaType) &&
    file.bytes <= imageBlockLimits.bytes &&
    (file.width ?? 0) <= imageBlockLimits.pixels &&
    (file.height ?? 0) <= imageBlockLimits.pixels
  )
}

/**
 * The content of a user message. A message with no files keeps its text as
 * it is. Each file needs its copy: a draft whose files have none throws, so
 * the log never shows a file that the agent did not get.
 */
export async function userContent(
  message: DriverDraft,
): Promise<string | UserContent> {
  const refs = message.attachments ?? []
  if (refs.length === 0) return message.text
  const files = message.files ?? []
  if (
    files.length !== refs.length ||
    files.some((file, index) => file.id !== refs[index]?.id)
  ) {
    throw new Error("The files of the message have no copies.")
  }
  const images: ImageBlock[] = []
  const names: string[] = []
  const lines: string[] = []
  let imageBytes = 0
  for (const file of files) {
    if (
      fitsBlock(file) &&
      images.length < imageBlockLimits.blocks &&
      imageBytes + file.bytes <= imageBlockLimits.messageBytes
    ) {
      const bytes = await file.read()
      // The bytes count, not the row: a stored file of another size than
      // its row goes by its path.
      if (bytes !== null && bytes.byteLength === file.bytes) {
        imageBytes += bytes.byteLength
        images.push(imageBlock(file.mediaType, bytes))
        names.push(file.name)
        continue
      }
    }
    lines.push(attachedLine(file))
  }
  // An image block has no name. With two or more, the text can name one of
  // them ("image 2.png"), so a line says which block it is.
  const named =
    names.length < 2
      ? []
      : names.map((name, index) => `Image ${index + 1}: ${quotedLine(name)}`)
  return messageContent(message.text, { images, lines: [...named, ...lines] })
}
