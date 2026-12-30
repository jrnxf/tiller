// The output of a command as plain text. A command writes for a terminal:
// colors, cursor moves, titles, and progress bars that write one line again
// and again.

// The color and cursor sequences of a terminal (CSI), its titles (OSC), and
// its character sets: `tput sgr0` writes `ESC ( B`. A title ends at its line:
// one with no end must not hide the lines after it.
const sequences =
  // oxlint-disable-next-line no-control-regex -- these are the characters to remove
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b\r\n]*(?:\u0007|\u001b\\)?|[ -/]+[0-~]|[@-Z\\^_])/g
// oxlint-disable-next-line no-control-regex -- these are the characters to remove
const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

// A sequence that has no end yet, or a carriage return whose next character
// did not come: only that character says if the line starts again.
const unfinished =
  // oxlint-disable-next-line no-control-regex -- these are the characters to find
  /(?:\u001b(?:\[[0-?]*[ -/]*|[ -/]+)?|\r+)$/
const unfinishedMax = 1024

// oxlint-disable-next-line no-control-regex -- these are the characters to find
const openTitle = /^\u001b\][^\u0007\u001b\r\n]*\u001b?$/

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

/** Where a sequence with no end yet starts, or the length of the text. */
export function unfinishedAt(raw: string): number {
  // A title waits at any length: the text after a part of it can be the rest
  // of a URL with a password.
  const title = raw.lastIndexOf("\u001b]")
  if (title >= 0 && openTitle.test(raw.slice(title))) return title
  const from = Math.max(0, raw.length - unfinishedMax)
  const found = unfinished.exec(raw.slice(from))
  return found === null ? raw.length : from + found.index
}
