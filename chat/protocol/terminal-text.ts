// The output of a command as plain text. A command writes for a terminal:
// colors, cursor moves, titles, and progress bars that write one line again
// and again.

// The color and cursor sequences of a terminal (CSI), its titles (OSC) and
// device strings (DCS), its character sets (`tput sgr0` writes `ESC ( B`), and
// the short ones, as `ESC 7`. CSI can start with one byte too. A title or a
// string ends at its line: one with no end must not hide the lines after it.
export const sequences =
  // oxlint-disable-next-line no-control-regex -- these are the characters to remove
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b(?:[\]PX^_][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)?|[ -/]+[0-~]|[0-OQ-WYZ\\`-~])/g
// oxlint-disable-next-line no-control-regex -- these are the characters to remove
export const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

// A sequence that has no end yet.
// oxlint-disable-next-line no-control-regex -- these are the characters to find
const unfinished = /(?:\u001b\[|\u009b)[0-?]*[ -/]*$|\u001b[ -/]*$/
// A carriage return with no character after it yet: only that character says
// if the line starts again. A bar can clear its line in between, as
// `\r ESC [ K` does.
const returned = new RegExp(`\\r(?:\\r|${sequences.source})*$`)
const unfinishedMax = 1024

// oxlint-disable-next-line no-control-regex -- these are the characters to find
const openTitle = /^\u001b[\]PX^_][^\u0007\u001b\r\n]*\u001b?$/

/** The text as a terminal ends with it: a progress line keeps its last state. */
export function plainText(raw: string): string {
  return raw
    .replaceAll(sequences, "")
    .split("\n")
    .map((line) => {
      // A pattern (`\r+$`) takes quadratic time on a long run of returns
      // with a character after it.
      let end = line.length
      while (line[end - 1] === "\r") end -= 1
      const kept = line.slice(0, end)
      return kept.slice(kept.lastIndexOf("\r") + 1).replaceAll(controls, "")
    })
    .join("\n")
}

/** Where the end starts that waits for its rest, or the length of the text. */
export function unfinishedAt(raw: string): number {
  // A title waits at any length: the text after a part of it can be the rest
  // of a URL with a password.
  const title = Math.max(
    ...["]", "P", "X", "^", "_"].map((one) => raw.lastIndexOf(`\u001b${one}`)),
  )
  const open = title >= 0 && openTitle.test(raw.slice(title))
  const at = open ? title : lastMatch(raw, unfinished)
  return lastMatch(raw.slice(0, at), returned)
}

/** Where the end of a text matches, or its length. */
function lastMatch(text: string, pattern: RegExp): number {
  const from = Math.max(0, text.length - unfinishedMax)
  const found = pattern.exec(text.slice(from))
  return found === null ? text.length : from + found.index
}
