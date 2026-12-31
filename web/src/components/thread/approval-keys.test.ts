import { expect, test } from "bun:test"

import {
  ALLOW_DELAY_MS,
  allowCounts,
  look,
  pressDoes,
  SETTLE_MS,
  type KeyPress,
  type Watch,
} from "./approval-keys"

/** Looks each 100ms from `from` up to `to`, as the card does. */
function stand(watch: Watch, mark: string | null, from: number, to: number) {
  let next = watch
  for (let at = from; at <= to; at += 100) next = look(next, mark, at)
  return next
}

const none: Watch = { mark: null, since: 0, at: 0 }
const press = (at: number, more: Partial<KeyPress> = {}): KeyPress => ({
  at,
  repeat: false,
  composing: false,
  focus: "composer",
  seen: true,
  ...more,
})

// The bug: ⌘↵ approves a command that the owner did not read. Each row is a
// way for that to happen, and the last look of the card before the press.
const read = stand(none, "one 4", 5000, 9000)
test.each<[string, Watch, KeyPress, ReturnType<typeof pressDoes>]>([
  ["a card that the owner had time to read", read, press(9050), "answer"],
  [
    "a new card takes the place of the one that the owner read",
    look(read, "two 9", 9100),
    press(9150),
    "stop",
  ],
  [
    "the press came before the card, and its handler ran late",
    stand(none, "two 9", 9100, 10_500),
    press(9090),
    "stop",
  ],
  [
    "the same approval comes again with another command",
    look(read, "one 12", 9100),
    press(9150),
    "stop",
  ],
  [
    "the older card is back after an answer, and the owner presses twice",
    look(stand(read, "two 9", 9100, 12_000), "one 4", 12_100),
    press(12_150),
    "stop",
  ],
  [
    "the draft left the field with ⌘↵, and the owner presses twice",
    look(stand(read, null, 9100, 12_000), "one 4", 12_100),
    press(12_150),
    "stop",
  ],
  [
    "a card that came while the page stood still",
    look(read, "one 4", 9000 + 2000),
    press(11_050),
    "stop",
  ],
  [
    "a long description pushes the command under the buttons",
    read,
    press(9050, { seen: false }),
    "stop",
  ],
  ["a held key", read, press(9050, { repeat: true }), "stop"],
  [
    "a draft in the field, or a dialog over the card",
    look(read, null, 9100),
    press(9150),
    "pass",
  ],
  [
    "the focus on the button of the lasting grant, under a dialog",
    look(read, null, 9100),
    press(9150, { focus: "card" }),
    "stop",
  ],
  ["another text field", read, press(9050, { focus: "text" }), "pass"],
  [
    "a link to another page, which ⌘↵ opens in a new tab",
    read,
    press(9050, { focus: "link" }),
    "pass",
  ],
  ["an input method", read, press(9050, { composing: true }), "pass"],
])("the approval keys: %s", (_, watch, key, does) => {
  expect(pressDoes(key, watch)).toBe(does)
})

test("the keys of a card work after it stood for the settle time", () => {
  const watch = stand(none, "one 4", 5000, 5000 + SETTLE_MS + 100)
  expect(pressDoes(press(5000 + SETTLE_MS - 1), watch)).toBe("stop")
  expect(pressDoes(press(5000 + SETTLE_MS), watch)).toBe("answer")
})

// Bug: a new card takes the place of the one under the pointer, and the click
// that was for the old card approves the new command.
test("a click allows only on a card that stood for the delay", () => {
  // The click came before the card, and its handler ran late.
  expect(allowCounts(5000, 4990)).toBe(false)
  expect(allowCounts(undefined, 9000)).toBe(false)
  expect(allowCounts(5000, 5000 + ALLOW_DELAY_MS - 1)).toBe(false)
  expect(allowCounts(5000, 5000 + ALLOW_DELAY_MS)).toBe(true)
})
