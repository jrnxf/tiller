// The content of a user message with attachments (interactive session spec
// 5.5, runner spec 5.9). The images go as base64 blocks before the text
// block, and the text ends with one `Attached:` line for each file that the
// agent reads from its path. The text block is always last: `claude`
// 2.1.332 takes a message as a skill call only when its last block is text
// that starts with `/` after white space. With an image after the `/` text,
// the skill does not start, and the model gets the text as plain text.
// The Claude driver of the runner builds its messages here.

import type { ImageType } from "./sniff"

/**
 * An image of the owner, as a base64 block of the Messages API (interactive
 * session spec 5.5). The block goes before the text block of its message.
 */
export type ImageBlock = {
  type: "image"
  source: {
    type: "base64"
    media_type: ImageType
    data: string
  }
}

/**
 * What a message of the owner sends besides its text: its images, and one
 * `Attached:` line for each file that the agent reads from its path.
 */
export type MessageAttachments = { images: ImageBlock[]; lines: string[] }

export type TextBlock = { type: "text"; text: string }

export type UserContent = (TextBlock | ImageBlock)[]

/** The block of an image, from its bytes. */
export function imageBlock(
  mediaType: ImageType,
  bytes: Uint8Array,
): ImageBlock {
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: mediaType,
      data: Buffer.from(bytes).toString("base64"),
    },
  }
}

/** The text of a message and its `Attached:` lines. */
export function messageText(text: string, lines: readonly string[]): string {
  if (lines.length === 0) return text
  const attached = lines.join("\n")
  return text === "" ? attached : `${text}\n\n${attached}`
}

export function messageContent(
  text: string,
  attachments?: MessageAttachments,
): UserContent {
  const full = messageText(text, attachments?.lines ?? [])
  const images = attachments?.images ?? []
  if (images.length === 0) return [{ type: "text", text: full }]
  // The API refuses an empty text block. A resume can have no text.
  if (full === "") return images
  return [...images, { type: "text", text: full }]
}

const MIB = 1024 * 1024

/** A size for a line of the model or a message of the API: 12 KiB, 3.4 MiB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < MIB) return `${round(bytes / 1024)} KiB`
  if (bytes < 1024 * MIB) return `${round(bytes / MIB)} MiB`
  return `${round(bytes / (1024 * MIB))} GiB`
}

function round(value: number): string {
  if (Number.isInteger(value) || value >= 10) return String(Math.round(value))
  return value.toFixed(1)
}
