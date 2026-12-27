// The limits of the attachments of the runner (runner spec 5.9 and the
// owner's picks of 2026-12-21, item 2). The host has limits of its own
// (platform/attachments/limits.ts). These follow T3 Code.

import {
  fileLimits,
  type AttachmentCapability,
} from "@jrnxf/tiller/chat/protocol"
import { nameBreaksLine, nameHasSeparator } from "@jrnxf/tiller/chat/server"

/** One mebibyte, the unit of each limit. */
export const MIB = 1024 * 1024

export const attachmentLimits = {
  /** One image. The hub copy keeps the same limits (`fileLimits`). */
  imageBytes: fileLimits.imageBytes,
  /** One other file. */
  fileBytes: fileLimits.fileBytes,
  /** The references of one message. */
  messageFiles: 100,
  /** The bytes of one message, from the sizes of the rows. */
  messageBytes: 80 * MIB,
  /**
   * The distinct files that one thread shows with `chat.show`, in all, as
   * the host limits a chat (`chatFileBytes` of platform/attachments).
   */
  chatFileBytes: 100 * MIB,
  /** The longest name, in characters, as the host checks. */
  nameLength: 255,
  /** An upload that no owner holds goes this long after its last upload. */
  unsentMs: 24 * 60 * 60 * 1000,
  /** The time between two sweeps. */
  sweepMs: 60 * 60 * 1000,
} as const

/** The files that a thread takes when its driver takes files (spec 5.9). */
export const attachmentsCan: AttachmentCapability = {
  kinds: ["image", "file"],
  maxBytes: attachmentLimits.fileBytes,
  maxImageBytes: attachmentLimits.imageBytes,
  maxMessageBytes: attachmentLimits.messageBytes,
  maxFiles: attachmentLimits.messageFiles,
}

/**
 * Whether the runner takes a name from the app: 1 to 255 characters, no
 * `/` or `\` (`nameHasSeparator`), and no character that breaks a line of
 * text (`nameBreaksLine`: a control character, a line or paragraph
 * separator, a bidi control). The bytes live under their hash, so
 * `.gitignore` is a good name. The UI and the prompt of the agent show the
 * name, and a line break in it would look like a second line.
 */
export function nameIsValid(name: string): boolean {
  const length = [...name].length
  return (
    length >= 1 &&
    length <= attachmentLimits.nameLength &&
    !nameHasSeparator(name) &&
    !nameBreaksLine(name)
  )
}
