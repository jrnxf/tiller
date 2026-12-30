import { describe, expect, test } from "bun:test"

import {
  commandLine,
  diffView,
  partialCommandLine,
  terminalView,
} from "./steps"

import type { StreamStep } from "./run-stream"

// A long output as the block reads it: the first 10 000 and the last 20 000
// characters, with the cut line between them.
function cutOutput(text: string, log: string): string {
  return `${text.slice(0, 10_000)}\n[The middle of the output is cut here. The full output is in ${log}]\n${text.slice(-20_000)}`
}

function tool(over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: 1,
    kind: "tool",
    status: "done",
    toolName: "shell.run",
    toolUseId: "toolu_1",
    parentToolUseId: null,
    text: "",
    input: { command: "bun test" },
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: "terminal",
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: null,
    openedAt: null,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

describe("terminalView", () => {
  // Bug: a command that failed, or that was killed, shows the pill of a
  // command that passed. The texts are those that `shell.run` wrote.
  test("reads how the command ended from the first sentence of its result", () => {
    const ends = [
      "Exit code 0 after 2.3 s.\n 6 pass\n",
      "Exit code 127 after 0.0 s.\nsh: 1: bunx: not found\n",
      "Exit code 0 after 0.3 s. It wrote no output.",
      "The command was killed after 600 s, at its time limit. Its output so far:\nready in 412 ms\n",
      "The command was killed when the host or its container stopped. The files that it wrote before that are in the workspace. Its output so far: It wrote no output.",
      // Not the result of a command: it shows whole, and claims no end.
      "Exit code 0 is what the note says.",
    ].map((output) => {
      const view = terminalView(tool({ output }))
      return [view.end, view.head]
    })
    expect(ends).toEqual([
      [{ kind: "exit", code: 0 }, " 6 pass"],
      [{ kind: "exit", code: 127 }, "sh: 1: bunx: not found"],
      [{ kind: "exit", code: 0 }, ""],
      [{ kind: "timeout", limitSec: 600 }, "ready in 412 ms"],
      [{ kind: "interrupted" }, ""],
      [{ kind: "unknown" }, "Exit code 0 is what the note says."],
    ])
  })

  // Bug: the live output of a command is plain, and at the end of the command
  // the color codes and each state of a progress bar came into the text.
  test("shows the final output with no terminal codes", () => {
    const output = "\u001b[32m(pass)\u001b[0m one\n10%\r55%\r100%\r\ndone\n"
    expect(terminalView(tool({ output })).head).toBe("(pass) one\n100%\ndone")
  })

  // Bug: the owner reads a long output as complete, with the cut line of the
  // model lost in the middle of 30 000 characters.
  test("splits a long output at the cut that the runner made", () => {
    const output = `${"a".repeat(25_000)}\n${"b".repeat(25_000)}\n`
    const log = "/work/logs/toolu_1/output"
    const view = terminalView(
      tool({ output: `Exit code 1 after 9.0 s.\n${cutOutput(output, log)}` }),
    )
    expect(view.end).toEqual({ kind: "exit", code: 1 })
    expect(view.head).toBe("a".repeat(10_000))
    expect(view.tail).toBe("b".repeat(19_999))
    expect(view.cut).toEqual({
      at: "middle",
      log,
      headChars: 10_000,
      tailChars: 20_000,
    })
  })

  // Bug: a command that runs shows an empty block, or a command of a run
  // that the owner cancelled loses the output that came.
  test("shows the live output of a call with no result", () => {
    const running = tool({ status: "running", liveOutput: "ok 1\nok 2\n" })
    expect(terminalView(running)).toMatchObject({
      command: "bun test",
      end: { kind: "running" },
      head: "ok 1\nok 2",
      cut: null,
    })
    expect(terminalView({ ...running, status: "stopped" }).end).toEqual({
      kind: "stopped",
    })
  })

  // Bug: after a reload, a command that printed six lines before its turn
  // failed says "(no output)".
  test("a command with no result says that its output was not kept", () => {
    const stopped = tool({ status: "stopped", callStartedAt: 1_000 })
    expect(terminalView(stopped).cut).toEqual({ at: "all" })
    // An approval still held this one, so it never ran.
    expect(terminalView({ ...stopped, callStartedAt: null }).cut).toBeNull()
  })

  test("a command of more lines shows its first line on the line of the step", () => {
    expect(commandLine("cat > seed.sh <<'EOF'\nset -eu\nEOF")).toBe(
      "cat > seed.sh <<'EOF' …",
    )
    expect(commandLine("bun test")).toBe("bun test")
  })

  // Bug: the text of a command that streams must only grow. A `cd` in
  // front showed, then went away when its `&&` came, and the line jumped.
  test("a command that streams shows a growing prefix of its final line", () => {
    for (const command of [
      "cd /work/repo && cd src; bun test",
      'cd "a;b & c" && ls',
      "cat > seed.sh <<'EOF'\nset -eu\nEOF",
    ]) {
      const final = commandLine(command)
      let shown = ""
      for (let end = 0; end <= command.length; end++) {
        const line = partialCommandLine(command.slice(0, end))
        expect(line.startsWith(shown)).toBe(true)
        expect(final.startsWith(line)).toBe(true)
        shown = line
      }
      expect(shown).toBe(final)
    }
  })
})

describe("diffView", () => {
  const edit = `--- /work/repo/src/greet.ts
+++ /work/repo/src/greet.ts
@@ -1,3 +1,4 @@
 export function greet(name: string): string {
-  return \`Hello, \${name}.\`
+  const word = "Hi"
+  return \`\${word}, \${name}.\`
 }
@@ -20,2 +21,2 @@
 
-export const old = 1
+export const next = 1
\\ No newline at end of file
`

  // Bug: the diff numbers its lines from 1, or counts a removed line, so the
  // owner cannot find a changed line in the file.
  test("numbers the lines as the new file has them", () => {
    const view = diffView(tool({ format: "diff", output: edit }))
    expect(view).toMatchObject({
      path: "/work/repo/src/greet.ts",
      added: 3,
      removed: 2,
    })
    expect(
      view?.lines.map((line) =>
        "line" in line ? `${line.kind} ${line.line}` : line.kind,
      ),
    ).toEqual([
      "same 1",
      "removed null",
      "added 2",
      "added 3",
      "same 4",
      "gap",
      "same 21",
      "removed null",
      "added 22",
      "note",
    ])
  })

  // Bug: a note on a removed line cannot name its line, because the old
  // file has no numbers in the diff (notes spec 5.4).
  test("a removed line has no old line number", () => {
    const view = diffView(tool({ format: "diff", output: edit }))
    expect(
      view?.lines.map((line) =>
        "oldLine" in line ? `${line.kind} ${line.oldLine}` : line.kind,
      ),
    ).toEqual([
      "same 1",
      "removed 2",
      "added",
      "added",
      "same 3",
      "gap",
      "same 20",
      "removed 21",
      "added",
      "note",
    ])
  })

  // Bug: a diff over 30 000 characters shows wrong line numbers after its
  // cut, and counts only the lines that are left.
  test("gives no number and no count after a cut", () => {
    const rows = Array.from({ length: 4_000 }, (_, n) => `+line ${n}`)
    const patch = `--- /dev/null\n+++ /work/repo/big.txt\n@@ -0,0 +1,4000 @@\n${rows.join("\n")}\n`
    const view = diffView(
      tool({ format: "diff", output: cutOutput(patch, "/work/logs/x/diff") }),
    )
    const cut = view?.lines.findIndex((line) => line.kind === "cut") ?? -1
    expect(cut).toBeGreaterThan(0)
    expect(view?.lines[cut - 1]).toMatchObject({ kind: "added" })
    expect(view?.lines.at(-1)).toEqual({
      kind: "added",
      text: "line 3999",
      line: null,
    })
    expect(view?.added).toBeNull()
  })

  // Bug: the cut of a long diff falls inside a line whose rest starts with
  // "-", and the view shows a removed line that the edit never removed.
  test("shows the first row after a cut as it is", () => {
    const output = [
      "--- /work/repo/a.sql",
      "+++ /work/repo/a.sql",
      "@@ -1,3 +1,3 @@",
      " select 1;",
      "[The middle of the output is cut here. The full output is in /work/logs/x/diff]",
      "-- a comment",
      "+select 2;",
    ].join("\n")
    const view = diffView(tool({ format: "diff", output }))
    expect(view?.lines.slice(-2)).toEqual([
      { kind: "same", text: "-- a comment", line: null, oldLine: null },
      { kind: "added", text: "select 2;", line: null },
    ])
  })

  // Bug: a write that changed nothing shows an empty diff block, and its
  // sentence is lost.
  test("is null for a result that is not a diff", () => {
    const output =
      "/work/repo/NOTES.md already has this content, so nothing changed."
    expect(diffView(tool({ format: "diff", output }))).toBeNull()
    expect(diffView(tool({ format: "diff", output: null }))).toBeNull()
  })
})
