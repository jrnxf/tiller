// The icon of a repository, which the runner serves (thread protocol spec
// 5.29).

/** The largest icon of a repository, an upload of the owner or a file. */
export const ICON_MAX_BYTES = 256 * 1024

export type IconType = "image/svg+xml" | "image/png" | "image/x-icon"

// The first bytes of an image that is no text.
const signatures: readonly [IconType, readonly number[]][] = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["image/x-icon", [0x00, 0x00, 0x01, 0x00]],
]

/**
 * The type of an icon by its bytes, or null for one that the runner does not
 * take: another type, or a file that is empty or too large. A long comment or
 * doctype can come before the svg element, so the scan reads the whole file.
 * An SVG is not trusted: the runner sends it with a sandbox CSP.
 */
export function iconTypeOf(bytes: Uint8Array): IconType | null {
  if (bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return null
  const found = signatures.find(([, start]) =>
    start.every((byte, index) => bytes[index] === byte),
  )
  if (found !== undefined) return found[0]
  return /<svg[\s>]/i.test(new TextDecoder().decode(bytes))
    ? "image/svg+xml"
    : null
}
