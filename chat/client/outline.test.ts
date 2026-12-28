import { describe, expect, test } from "bun:test"

import { buildOutline, classifyCall, foldLine } from "./outline"
import { stripCd } from "./steps"
import { buildTurns } from "./turns"

import type { StreamStep } from "./run-stream"

function step(n: number, over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: n,
    kind: "text",
    status: "done",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    text: "",
    input: null,
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: n,
    openedAt: n * 1000,
    inputAt: null,
    callStartedAt: null,
    resultAt: n * 1000 + 500,
    usageAt: null,
    durationMs: 500,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

const say = (n: number, text: string) => step(n, { text })
const call = (
  n: number,
  toolName: string,
  input: StreamStep["input"],
  over: Partial<StreamStep> = {},
) => step(n, { kind: "tool", toolName, input, output: "ok", ...over })
const bash = (n: number, command: string, over: Partial<StreamStep> = {}) =>
  call(n, "Bash", { command }, over)
const create = (n: number, id: number, subject: string) =>
  call(
    n,
    "TaskCreate",
    { subject },
    { output: `Task #${id} created successfully: ${subject}` },
  )
const update = (n: number, taskId: string, status: string) =>
  call(
    n,
    "TaskUpdate",
    { taskId, status },
    { output: `Updated task #${taskId} status` },
  )

function outline(steps: StreamStep[], live = false, replied = false) {
  const now = (steps.at(-1)?.step ?? 0) * 1000 + 1000
  const turns = buildTurns({
    view: { steps, startedAt: 0, endedAt: live ? null : now, waits: [] },
    live,
    now,
    finished: null,
  })
  return buildOutline({
    turns: turns.map((turn) => ({ turn, failedStep: null })),
    waits: [],
    now,
    live,
    replied,
  })
}

const text = (parts: ReturnType<typeof foldLine>) =>
  parts
    .map((p) =>
      [p.lead, p.names.map((n) => `\`${n}\``).join(", "), p.tail]
        .filter(Boolean)
        .join(" "),
    )
    .join(", ")

describe("classifyCall", () => {
  // Builder run #25 changed most files with a command, so a fold that took
  // each command for a run hid the edits.
  test("a command that writes a file is an edit, and one that only reads is not", () => {
    const kind = (command: string) => {
      const { kind, via } = classifyCall(bash(1, command), null)
      return via === null ? kind : `${kind} via ${via}`
    }
    expect(kind("cd /work/repo && sed -i 's/a/b/' chat/client/turns.ts")).toBe(
      "edit via sed",
    )
    expect(kind("cat > web/src/a.tsx <<'EOF'\nx\nEOF")).toBe("edit via heredoc")
    expect(kind(`python3 -c "open('a.ts','w').write('x')"`)).toBe(
      "edit via script",
    )
    expect(kind(`bun -e 'await Bun.write("a.ts", "x")'`)).toBe(
      "edit via script",
    )
    expect(kind(`python3 -c "print(open('a.ts').read())"`)).toBe("run")
    expect(kind("cd /work/repo; sed -n 1,40p platform/db/runs.ts")).toBe("read")
    expect(kind("grep -rn chatShow platform | head")).toBe("search")
    expect(kind("ls web/src/components")).toBe("list")
    expect(kind("git diff --stat")).toBe("read")
    expect(kind("git commit -m 'x'")).toBe("run")
    expect(kind("rm web/src/old.tsx")).toBe("delete")
    expect(kind("bun test chat/client > /work/test.log 2>&1")).toBe("run")
  })

  test("a script is an edit only when it writes a file inside the work folder", () => {
    const kind = (command: string) =>
      classifyCall(bash(1, command), "/work/repo").kind
    expect(kind(`python3 -c "open('/tmp/a.bin','wb').write(b'x')"`)).toBe("run")
    expect(kind(`python3 -c "open('src/a.py','w').write('x')"`)).toBe("edit")
    expect(kind(`node -e 'fs.writeFileSync("/work/repo/a.ts", "x")'`)).toBe(
      "edit",
    )
    expect(
      kind(
        "bun -e 'Bun.write(`${os.tmpdir()}/a.tgz`, await fetch(\"https://example.com/x/a.tgz\"))'",
      ),
    ).toBe("run")
  })

  test("the cd in front of a command does not show", () => {
    expect(stripCd("cd /work/repo && bun test")).toBe("bun test")
    expect(stripCd("cd /work/repo; cd web && bun x tsc")).toBe("bun x tsc")
    expect(stripCd("bun test")).toBe("bun test")
  })
})

describe("foldLine", () => {
  // Builder run #38 showed 7 rows for 7 edits of one file. Its fold says so
  // in one line.
  test("a fold counts reads and commands, and names a file that it edited", () => {
    const { sections } = outline([
      say(1, "Reading the executor."),
      call(2, "Read", { file_path: "/work/repo/runner/executor.ts" }),
      call(3, "Read", { file_path: "/work/repo/runner/ledger.ts" }),
      call(4, "Read", { file_path: "/work/repo/runner/executor.ts" }),
      call(5, "Grep", { pattern: "x" }),
      bash(6, "cd /work/repo && sed -i 's/a/b/' chat/client/chat.ts"),
      call(7, "Edit", { file_path: "/work/repo/chat/client/chat.ts" }),
      bash(8, "cd /work/repo && bun test"),
    ])
    expect(text(foldLine(sections[0]?.calls ?? []))).toBe(
      "Read 2 files, searched once, edited `chat.ts` 2 times, ran 1 command",
    )
    const many = outline([
      say(1, "Editing."),
      call(2, "Edit", { file_path: "/work/repo/a.ts" }),
      call(3, "Edit", { file_path: "/work/repo/b.ts" }),
      call(4, "Write", { file_path: "/work/repo/c.ts" }),
    ])
    expect(text(foldLine(many.sections[0]?.calls ?? []))).toBe("Edited 3 files")
  })

  // A `bun -e` call that downloaded a release with fetch showed as "1 edit".
  test("a script that downloads a file outside the work is a run, not an edit", () => {
    const fold = (command: string) => {
      const { sections } = outline([
        say(1, "Fetching the release."),
        bash(2, "cd /work/repo && bun test"),
        bash(3, `cd /work/repo && ${command}`),
      ])
      return text(foldLine(sections[0]?.calls ?? []))
    }
    const download = (to: string) =>
      `bun -e 'await Bun.write("${to}", await fetch("https://example.com/a").then((r) => r.arrayBuffer()))'`
    expect(fold(download("/work/dl/tool.tgz"))).toBe("Ran 2 commands")
    expect(fold(download("/work/repo/vendor/tool.tgz"))).toBe(
      "Edited `tool.tgz`, ran 1 command",
    )
    expect(fold(download("vendor/tool.tgz"))).toBe(
      "Edited `tool.tgz`, ran 1 command",
    )
  })

  test("a failed call that the run went on from counts as recovered", () => {
    const { sections } = outline([
      say(1, "Trying the test."),
      bash(2, "bun test", { isError: true }),
      bash(3, "bun test"),
    ])
    const [section] = sections
    expect(section?.calls.map((c) => c.recovered)).toEqual([true, false])
    expect(foldLine(section?.calls ?? []).at(-1)).toMatchObject({
      lead: "recovered from 1 failure",
      quiet: true,
    })
  })

  test("in a live run, the last failed call counts as recovered once the reply starts", () => {
    const steps = [
      say(1, "Trying the test."),
      bash(2, "bun test", { isError: true }),
    ]
    // The error can still end the run, so it is not recovered yet.
    expect(outline(steps, true).sections[0]?.calls[0]?.recovered).toBe(false)
    // The reply came after it, so the label does not change at the run end.
    expect(outline(steps, true, true).sections[0]?.calls[0]?.recovered).toBe(
      true,
    )
  })
})

describe("buildOutline", () => {
  // The cuts of builder run #25: the plan, two tasks done together, two more
  // done together, then the pull request.
  test("the task list cuts the work into chapters", () => {
    const { chapters, sections } = outline([
      say(1, "Reading the rules."),
      call(2, "Read", { file_path: "/work/repo/CLAUDE.md" }),
      create(3, 1, "Database"),
      create(4, 2, "Service"),
      create(5, 3, "Tool"),
      say(6, "Starting with the database."),
      update(7, "1", "in_progress"),
      call(8, "Edit", { file_path: "/work/repo/runner/db/a.ts" }),
      call(9, "Edit", { file_path: "/work/repo/runner/db/b.ts" }),
      update(10, "1", "completed"),
      update(11, "2", "completed"),
      update(12, "3", "in_progress"),
      say(13, "Now the tool."),
      bash(14, "cd /work/repo && sed -i 's/a/b/' platform/tool.ts"),
      update(15, "3", "completed"),
      say(16, "Opening the pull request."),
      call(17, "pr.open", {}),
    ])
    expect(
      chapters?.map((c) => ({
        title: c.title,
        tasks: c.tasks.map((t) => t.subject),
        files: c.files,
      })),
    ).toEqual([
      { title: "Explore and plan", tasks: [], files: 0 },
      { title: "Database", tasks: ["Database", "Service"], files: 2 },
      { title: "Tool", tasks: ["Tool"], files: 1 },
      { title: "Wrap up", tasks: [], files: 0 },
    ])
    // No section runs over the end of a chapter.
    const owned = chapters?.flatMap((c) => c.sections.map((s) => s.id))
    expect(owned).toEqual(sections.map((s) => s.id))
  })

  test("a run with no task list has no chapters", () => {
    const { chapters, sections } = outline([
      say(1, "Looking."),
      call(2, "Read", { file_path: "a.ts" }),
      say(3, "Done."),
    ])
    expect(chapters).toBeNull()
    expect(sections).toHaveLength(2)
  })

  test("a call that runs is not in the count until it ends", () => {
    // The count of the header and the fold of the section cover the same
    // calls: while a Bash call runs, the header said 8 and the fold said 7.
    const { calls, sections } = outline([
      say(1, "Looking."),
      call(2, "Read", { file_path: "a.ts" }),
      bash(3, "bun test", { status: "running", output: null, resultAt: null }),
    ])
    expect(sections.map((s) => s.calls.length)).toEqual([1])
    expect(calls).toBe(1)
  })

  test("the result call is no work", () => {
    const { calls } = outline([
      say(1, "Done."),
      call(2, "StructuredOutput", { sentence: "Done." }),
    ])
    expect(calls).toBe(0)
  })
})
