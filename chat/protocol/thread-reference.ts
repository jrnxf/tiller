import { LINK_SCHEME } from "./link-scheme"

export type ThreadReference = { id: string; title: string }
/** A file of the message at its place in the text. `file` is its id. */
export type FileReference = { file: string; name: string }

export const threadLinkPrefix = `${LINK_SCHEME}://threads/`
export const threadLinkIdPattern =
  "[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}"
const fileLinkPrefix = `${LINK_SCHEME}://files/`
const label = String.raw`\[((?:[^\[\]\\\r\n]|\\.)+)\]`
const markdown = new RegExp(
  String.raw`(?<!!)${label}\((?:${threadLinkPrefix}(${threadLinkIdPattern})|${fileLinkPrefix}([\w-]{1,128}))\)`,
  "g",
)

const filesBeforeCommand = new RegExp(
  String.raw`^(?:\s*${label}\(${fileLinkPrefix}[\w-]{1,128}\))+\s*(?=/\S)`,
)

/** The text of a link before its brackets close it early. */
export function linkLabel(label: string): string {
  return label.replace(/[\\[\]]/g, "\\$&")
}

/** The text form of a file reference: `[name](tiller://files/<id>)`. */
export function fileLink({ file, name }: FileReference): string {
  const label = name.replace(/\s+/gu, " ").trim() || "file"
  return `[${linkLabel(label)}](${fileLinkPrefix}${file})`
}

/**
 * The text of a message, split at its links to threads and to files. Only
 * our links are markup. Code, emphasis and other URLs stay literal.
 */
export function messageParts(
  text: string,
): (string | ThreadReference | FileReference)[] {
  const result: (string | ThreadReference | FileReference)[] = []
  let start = 0
  for (const match of text.matchAll(markdown)) {
    const [, label, id, file] = match
    if (!label) continue
    const name = label.replace(/\\([\\[\]])/g, "$1")
    if (match.index > start) result.push(text.slice(start, match.index))
    if (id) result.push({ id, title: name })
    else if (file) result.push({ file, name })
    start = match.index + match[0].length
  }
  if (start < text.length) result.push(text.slice(start))
  return result
}

/** The text with each file link replaced by what `write` gives for it. */
export function mapFileLinks(
  text: string,
  write: (reference: FileReference) => string,
): string {
  return text.replace(markdown, (whole, label: string, _id, file?: string) =>
    file ? write({ file, name: label.replace(/\\([\\[\]])/g, "$1") }) : whole,
  )
}

/** The files that the text does not name at a place of its own. */
export function filesOutOfText<File extends { id: string }>(
  text: string,
  files: readonly File[] = [],
): File[] {
  const named = new Set(
    messageParts(text).flatMap((part) =>
      typeof part !== "string" && "file" in part ? [part.file] : [],
    ),
  )
  return files.filter((file) => !named.has(file.id))
}

/**
 * The text with no names of files before a command at its start: an agent
 * runs a command only when the message starts with it.
 */
export function commandFirst(text: string): string {
  return text.replace(filesBeforeCommand, "")
}

/** The text with the plain name in place of each file link. */
export function plainFiles(text: string): string {
  return mapFileLinks(text, ({ name }) => name)
}

/** What a link reads as. */
export function nameOf(link: ThreadReference | FileReference): string {
  return "file" in link ? link.name : link.title
}

/** The text with the plain name in place of each link, for a line of text. */
export function plainLinks(text: string): string {
  return messageParts(text)
    .map((part) => (typeof part === "string" ? part : nameOf(part)))
    .join("")
}
