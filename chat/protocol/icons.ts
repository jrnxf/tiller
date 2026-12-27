// The icon of a repository, from the runner to the hub (thread protocol spec
// 5.29). The runner offers the icon of each repository that its threads name,
// with the hash of the bytes. The hub asks only for the bytes that it lacks.

/** The largest icon of a repository, an upload of the owner or a file. */
export const ICON_MAX_BYTES = 256 * 1024

/**
 * True when the bytes are an SVG of a size that the hub takes. A long comment
 * or doctype can come before the svg element, so the scan reads the whole
 * file. An SVG is not trusted: the hub sends it with a sandbox CSP.
 */
export function isSvgIcon(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return false
  return /<svg[\s>]/i.test(new TextDecoder().decode(bytes))
}
