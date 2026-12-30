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

/** What the app can show of a file, from its kind and its name. */
export type FileShape =
  | "image"
  | "video"
  | "markdown"
  | "table"
  | "pdf"
  | "text"
  | "none"

/** The type of each video that a browser can play, by extension. */
const VIDEO_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
}

/** The files whose bytes are no text. Any other name can hold text. */
const NO_TEXT =
  /^(zip|gz|tgz|tar|bz2|xz|zst|7z|rar|dmg|pkg|iso|exe|dll|so|dylib|bin|wasm|docx?|xlsx?|pptx?|pages|numbers|key|psd|ai|sketch|fig|avif|heic|heif|bmp|tiff?|ico|mp3|m4a|wav|aac|flac|ogg|avi|mkv|wmv|ttf|otf|woff2?|eot|sqlite3?|db|class|jar|pyc|o|a)$/

/** The extension in lower case, or "" for a name with none. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

export function fileShape({
  name,
  kind,
}: {
  name: string
  kind: "image" | "file"
}): FileShape {
  if (kind === "image") return "image"
  const extension = extensionOf(name)
  if (Object.hasOwn(VIDEO_TYPES, extension)) return "video"
  if (extension === "pdf") return "pdf"
  if (extension === "md" || extension === "markdown") return "markdown"
  if (extension === "csv" || extension === "tsv") return "table"
  return NO_TEXT.test(extension) ? "none" : "text"
}

/** An image or a video: it shows as a picture, and opens in the lightbox. */
export function isMedia(file: { name: string; kind: "image" | "file" }) {
  const shape = fileShape(file)
  return shape === "image" || shape === "video"
}

/**
 * The bytes with the type that a `<video>` needs. The runner answers each
 * file that is no image as `application/octet-stream`.
 */
export function playable(blob: Blob, name: string): Blob {
  const type = VIDEO_TYPES[extensionOf(name)]
  return type === undefined ? blob : blob.slice(0, blob.size, type)
}

/** "ZIP · 8.4 MiB": the second line of a file. */
export function fileLine({ name, bytes }: { name: string; bytes: number }) {
  return `${extensionOf(name).toUpperCase() || "File"} · ${sizeLabel(bytes)}`
}

/** A long name keeps its start and its end, so the extension shows. */
export function shortName(name: string): string {
  const letters = Array.from(name)
  return letters.length > 36
    ? `${letters.slice(0, 21).join("")}…${letters.slice(-14).join("")}`
    : name
}

/** A name that no file of the draft has: `image.png`, then `image 2.png`. */
export function uniqueName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name
  const dot = name.lastIndexOf(".")
  const [start, end] =
    dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
  let count = 2
  while (taken.includes(`${start} ${count}${end}`)) count += 1
  return `${start} ${count}${end}`
}
