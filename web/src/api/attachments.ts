// The files of a message, as the composer names them.
import { formatBytes } from "@jrnxf/tiller/chat/server"

/** The image types that the model takes. The runner reads the first bytes. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

export function attachmentKind(type: string): "image" | "file" {
  return IMAGE_TYPES.has(type) ? "image" : "file"
}

/** "820 B", "14 KiB", "2.4 MiB": the units of the refusals of the runner. */
export const sizeLabel = formatBytes
