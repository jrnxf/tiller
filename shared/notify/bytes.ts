// The size of a push payload. A push service counts bytes, not characters.

const encoder = new TextEncoder()
/** The bytes of a text as UTF-8. */
export const size = (text: string) => encoder.encode(text).length

// The bytes that one code point takes inside a JSON string, as UTF-8.
function jsonBytes(point: number): number {
  if (point === 0x22 || point === 0x5c) return 2 // \" and \\
  if (point < 0x20) {
    // \b \t \n \f \r have a short escape. The rest are \u00XX.
    return point >= 0x08 && point <= 0x0d && point !== 0x0b ? 2 : 6
  }
  if (point < 0x80) return 1
  if (point < 0x800) return 2
  // A lone surrogate is written as \uXXXX.
  if (point >= 0xd800 && point <= 0xdfff) return 6
  return point < 0x10000 ? 3 : 4
}

const ellipsisBytes = 3

// Cuts the text so that its JSON string takes `limit` bytes or less (the
// quotes not counted). It cuts at a code point and marks the cut. One pass.
export function cut(text: string, limit: number): string {
  let total = 0
  for (const char of text) total += jsonBytes(char.codePointAt(0) ?? 0)
  if (total <= limit) return text
  if (limit < ellipsisBytes) return ""
  let used = 0
  let end = 0
  for (const char of text) {
    used += jsonBytes(char.codePointAt(0) ?? 0)
    if (used > limit - ellipsisBytes) break
    end += char.length
  }
  return `${text.slice(0, end)}…`
}
