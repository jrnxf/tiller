import { expect, test } from "bun:test"

import { trackOpen } from "../../thread/snapshot"
import { recordingSink } from "../contract"
import { liveOutputSink } from "../live-output"
import { innerCommand, makeCodexMap } from "./map"

// Bug: a Bash step shows the login shell around the command, or a wrong
// command, where Codex shows the command itself.
test.each([
  // Codex quotes the script only where it needs quotes.
  ["/bin/zsh -lc pwd", "pwd"],
  ["/bin/zsh -lc 'cd src && ls'", "cd src && ls"],
  // A quote inside the script, in both ways a shell can write it.
  [`/bin/zsh -lc 'echo '"'"'hi'"'"''`, "echo 'hi'"],
  [`/bin/bash -lc 'echo '\\''hi'\\'''`, "echo 'hi'"],
  // Not one plain shell word: the full text.
  ["/bin/zsh -lc 'ls' extra", "/bin/zsh -lc 'ls' extra"],
  ["/bin/zsh -lc $HOME", "/bin/zsh -lc $HOME"],
])("%s shows as %s", (command, shown) => {
  expect(innerCommand(command)).toBe(shown)
})

// Bug: Codex stops the live output of a command after 10,000 parts, and the
// page looks as if the command hangs.
test("the last live output of a Codex command says so on the page", () => {
  const map = makeCodexMap({ nextStep: 1, now: () => 0, log: () => {} })
  const record = recordingSink()
  const sink = liveOutputSink(record.sink, { set: () => null, clear() {} })
  const tracker = trackOpen()
  const send = (method: string, params: unknown) => {
    for (const one of map.notification(method, params) ?? []) {
      if (one.kind === "live") sink.live("t1", one.delta)
      else sink.event("t1", one.event)
    }
  }
  const item = {
    id: "c1",
    type: "commandExecution",
    command: "yes",
    status: "inProgress",
  }
  send("item/started", { threadId: "x", turnId: "y", item })
  for (let at = 1; at <= 10_000; at++) {
    send("item/commandExecution/outputDelta", {
      threadId: "x",
      turnId: "y",
      itemId: "c1",
      delta: `${at}\n`,
    })
  }
  for (const call of record.calls) {
    if (call.kind === "live") {
      tracker.see({ type: "delta", turn: "t1", delta: call.delta })
    } else if (call.kind === "event") {
      const entry = { seq: 1, at: 1, turn: "t1", event: call.event }
      tracker.see({ type: "entry", entry })
    }
  }
  // A page that opens now learns it from the snapshot.
  const [output] = tracker.open()?.toolOutputs ?? []
  expect(output?.last).toBe(true)
  expect(output?.text.endsWith("10000\n")).toBe(true)
})
