// The icon of a repository, which the runner serves (thread protocol spec
// 5.29).

/** The largest icon of a repository, an upload of the owner or a file. */
export const ICON_MAX_BYTES = 256 * 1024

/**
 * True when the bytes are an SVG of a size that the runner takes. A long comment
 * or doctype can come before the svg element, so the scan reads the whole
 * file. An SVG is not trusted: the runner sends it with a sandbox CSP.
 */
export function isSvgIcon(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return false
  return /<svg[\s>]/i.test(new TextDecoder().decode(bytes))
}
