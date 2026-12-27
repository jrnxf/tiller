// The files of a message, as the composer names them.
import { formatBytes } from "@platform/attachments/limits"

/** The image types that the model takes. The service reads the first bytes. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

export function attachmentKind(type: string): "image" | "file" {
  return IMAGE_TYPES.has(type) ? "image" : "file"
}

/** "820 B", "14 KiB", "2.4 MiB": the units of the refusals of the service. */
export const sizeLabel = formatBytes
