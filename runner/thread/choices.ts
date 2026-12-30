// The one cleaner of the model, mode and effort lists of every driver. The
// thread host keeps the lists in the state, and the runner sends that state
// to each view with each change, so a huge list of an agent (a repository
// `opencode.json` with a 5 MB model name) must not reach it.
import { cut } from "./slash-commands"

import type { DriverChoice } from "../queue/types"

/**
 * The longest label, in code points. A longer label is cut. The longest
 * real label seen, in the models.dev catalog of 10,769 models, is 67.
 */
export const CHOICE_LABEL_MAX = 200
/** The longest line of a choice, in code points. A longer line is cut. */
const CHOICE_LINE_MAX = 200
/**
 * The longest value, in code points. A row with a longer value is left out,
 * never cut: a cut value would pick another model or none. The longest real
 * value seen is 79.
 */
export const CHOICE_VALUE_MAX = 256
/** The most rows that a list keeps. The largest real provider has 590. */
export const CHOICE_ROWS_MAX = 1_000
/**
 * The most bytes of the clean list as JSON. The largest real provider is
 * 48,776 bytes, and 1,000 rows at the 99th percentile lengths are 120 KB.
 */
export const CHOICE_LIST_BYTES_MAX = 128 * 1024

const warned = new Set<string>()

/** A value that a list can hold whole: a string of at most the cap. */
export function valueFits(value: unknown): value is string {
  return typeof value === "string" && cut(value, CHOICE_VALUE_MAX) === value
}

/**
 * The list of a driver as the state keeps it: each label and line cut, the rows with
 * a value or a label that is not a string or a value that is too long left
 * out, each value once (the first row wins), and at most `CHOICE_ROWS_MAX`
 * rows and `CHOICE_LIST_BYTES_MAX` bytes. The runner logs once for each
 * agent and list when it leaves rows out.
 */
export function cleanChoices(
  list: readonly DriverChoice[],
  from: { agent: string; list: "model" | "mode" | "effort" },
): DriverChoice[] {
  const values = new Set<string>()
  const rows: DriverChoice[] = []
  let bytes = 2
  let left = 0
  for (const row of list as readonly unknown[]) {
    const { value, label, line } = (row ?? {}) as Record<string, unknown>
    if (!valueFits(value) || typeof label !== "string" || values.has(value)) {
      left += 1
      continue
    }
    const clean = {
      value,
      label: cut(label, CHOICE_LABEL_MAX),
      ...(typeof line === "string" && line !== ""
        ? { line: cut(line, CHOICE_LINE_MAX) }
        : {}),
    }
    const size = Buffer.byteLength(JSON.stringify(clean)) + 1
    if (
      rows.length === CHOICE_ROWS_MAX ||
      bytes + size > CHOICE_LIST_BYTES_MAX
    ) {
      left = list.length - rows.length
      break
    }
    values.add(value)
    rows.push(clean)
    bytes += size
  }
  const key = `${from.agent}\0${from.list}`
  if (left > 0 && !warned.has(key)) {
    warned.add(key)
    console.error(
      `The ${from.list} list of ${from.agent} keeps ${rows.length} of ${list.length} choices: some rows are over a cap or not valid.`,
    )
  }
  return rows
}
