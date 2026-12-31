import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readTaskOutput, TASK_OUTPUT_MAX } from "./task-output"

const folder = mkdtempSync(join(tmpdir(), "task-output-"))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const file = (task: string, text: string) => {
  const path = join(folder, `${task}.output`)
  writeFileSync(path, text)
  return path
}

// The path comes from the text of the agent, so a wrong read would put any
// file of the owner in the log of the thread.
test("only the regular output file of the task is read", () => {
  const path = file("t1", "1,204 rows\n")
  expect(readTaskOutput(path, "t1")).toMatchObject({
    output: "1,204 rows\n",
  })
  expect(readTaskOutput(path, "t2")).toBeNull()
  symlinkSync(path, join(folder, "t3.output"))
  expect(readTaskOutput(join(folder, "t3.output"), "t3")).toBeNull()
  expect(readTaskOutput(join(folder, "t4.output"), "t4")).toBeNull()
})

test("a long output keeps its end from a whole line, as plain text", () => {
  const lines = Array.from({ length: 4000 }, (_, i) => `line ${i}`)
  const long = `${lines.join("\n")}\n10%\r100%\n\u001b[31m1 fail\u001b[0m\n`
  const read = readTaskOutput(file("t5", long), "t5")
  expect(read?.outputCut).toBe(true)
  expect(read?.output.length).toBeLessThanOrEqual(TASK_OUTPUT_MAX)
  expect(read?.output).toMatch(/^line \d+\n/)
  expect(read?.output).toEndWith("line 3999\n100%\n1 fail\n")
})

// Bug: a progress bar is one long line, so its row said "(no output)".
test("a long progress bar keeps its last state", () => {
  const bar = Array.from({ length: 4000 }, (_, i) => `\r${i + 1}/4000`)
  const read = readTaskOutput(file("t6", `${bar.join("")}\n`), "t6")
  expect(read).toEqual({ output: "4000/4000\n", outputCut: true })
})

// Bug: a long key of more lines lost its first lines at the cut of the file,
// so no filter knew the rest of it.
test("an output that starts inside a key hides the rest of the key", () => {
  const key = `BEGIN\n${"maple77birch\n".repeat(20)}oakwillow END`
  const text = `${"x\n".repeat(200)}${key}\n`
  const long = text + "y".repeat(TASK_OUTPUT_MAX - 100)
  const read = readTaskOutput(file("t7", long), "t7", { DEPLOY_KEY: key })
  expect(read?.output).toStartWith("[redacted]\nyyy")
})
