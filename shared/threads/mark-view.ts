// The mark of a repository with no picture: two letters on a hue, both from
// its name (needs-you sidebar, decision 7). Each caller passes the label of
// the place (`owner/name` or a folder name), and the rule here keeps only
// the name, so a repository gets one mark on every screen.

/** The last part of a label: `owner/name` gives `name`. */
function markName(label: string): string {
  return label.split("/").at(-1) ?? label
}

/**
 * The two letters of a mark: the first letters of the first two words of
 * the name, else its first two letters.
 */
export function markLetters(label: string): string {
  const words = markName(label)
    .split(/[^a-z0-9]+/i)
    .filter((word) => word !== "")
  const [first = "", second] = words
  const letters =
    second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`
  return letters.toUpperCase()
}

/** The hue of a mark, from 0 to 359: a hash of the name. */
export function markHue(label: string): number {
  let hue = 0
  for (const char of markName(label))
    hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hue
}
