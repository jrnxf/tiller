import { afterEach, expect, test } from "bun:test"

import { recordingSink } from "./contract"
import { stoppedResult } from "./fake"
import { liveOutputSink } from "./live-output"

import type { ToolOutputEvent } from "@jrnxf/tiller/chat/protocol"

// A secret of the environment, with a name that says so.
const secret = "hunter2/hunter2-hunter2"
// A password that only its URL gives away.
const password = "swordfish-91-swordfish"

afterEach(() => {
  delete process.env["LIVE_TEST_TOKEN"]
  delete process.env["LIVE_TEST_KEY"]
})

/** A call on a clock that the test moves, and what a page shows of it. */
function start(token = secret) {
  process.env["LIVE_TEST_TOKEN"] = token
  const record = recordingSink()
  let now = 0
  const waiting = new Map<number, { at: number; run: () => void }>()
  let ids = 0
  const sink = liveOutputSink(record.sink, {
    set(run, ms) {
      waiting.set(++ids, { at: now + ms, run })
      return ids
    },
    clear: (id) => void waiting.delete(id as number),
  })
  const deltas = () =>
    record.calls.flatMap((call) =>
      call.kind === "live" && call.delta.type === "tool.output"
        ? [call.delta]
        : [],
    )
  return {
    sink,
    deltas,
    /** The errors of the turn that ended. */
    ended: () =>
      record.calls.flatMap((call) =>
        call.kind === "ended" ? call.outcome.result.errors : [],
      ),
    print(text: string, more: Partial<ToolOutputEvent> = {}) {
      sink.live("t1", {
        type: "tool.output",
        step: 1,
        toolUseId: "c1",
        text,
        ...more,
        stored: false,
      })
    },
    /** Moves the clock, and runs each timer that is due. */
    pass(ms: number) {
      now += ms
      for (const [id, timer] of waiting) {
        if (timer.at > now) continue
        waiting.delete(id)
        timer.run()
      }
    },
    /** The text on the page, as a client puts it together. */
    page: () =>
      deltas().reduce(
        (text, one) => (one.cut || one.replace ? "" : text) + one.text,
        "",
      ),
  }
}

// Bug: a command that prints 100 MB fills the wire and the memory of the page.
test("a command that floods sends little, and the page has its last lines", () => {
  const call = start()
  const lines = `${"x".repeat(99)}\n`.repeat(100)
  // 100 MB in ten seconds.
  for (let ms = 0; ms < 10_000; ms++) {
    call.print(lines)
    call.pass(1)
  }
  call.print("the last line\n")
  call.pass(1000)
  const sent = call.deltas().reduce((sum, one) => sum + one.text.length, 0)
  expect(sent).toBeLessThan(500_000)
  expect(call.deltas().length).toBeLessThan(45)
  expect(call.page().endsWith("x\nthe last line\n")).toBe(true)
  expect(call.page().length).toBeLessThanOrEqual(24_000)
})

// Bug: a page shows a key of the environment while a command runs, as the
// key came in two parts, had a color in it, or lost its start at a cut.
test("no part of a secret shows in the live output", () => {
  type Row = [string, (call: ReturnType<typeof start>) => void, string?]
  /** The secret is whole, and nothing comes after it for a while. */
  const whole = (name: string, token: string, text = token): Row => [
    name,
    (call) => {
      call.print(`KEY=${text}`)
      call.pass(1000)
      call.print("\nnext\n")
    },
    token,
  ]
  const parts: Row[] = [
    whole("that ends as it starts", "winter24-xkcd-winter24"),
    whole(
      "that starts again in its own end",
      "winter24-xkcd-winter24",
      "winter24-xkcd-winter24-xkcd-winter24",
    ),
    whole("with the slashes of a URL in it", "maple77-birch://oak"),
    whole("with Windows line ends", "maple77-birch\r\noak-willow\r\n"),
    whole(
      "with a `tput sgr0` in it",
      "maple77-birch-oak",
      "maple77\u001b(B\u001b[m-birch-oak",
    ),
    [
      "in two parts",
      (call) => {
        call.print(`KEY=${secret.slice(0, 12)}`)
        call.pass(1000)
        call.print(`${secret.slice(12)}\nnext\n`)
      },
    ],
    [
      "with a color in it",
      (call) => {
        call.print(`${secret.slice(0, 12)}\u001b[3`)
        call.pass(1000)
        call.print(`1m${secret.slice(12)}\u001b[0m\nnext\n`)
      },
    ],
    [
      "at each place of a cut, in one line with no end",
      (call) => {
        for (let step = 0; step < 60; step++) {
          call.print(`${secret} `.repeat(397) + "z".repeat(step))
          call.pass(1000)
        }
        call.print("next\n")
      },
    ],
    [
      "at the start of an output that the agent cut",
      (call) => call.print(`${secret.slice(5)}\nnext\n`, { cut: true }),
    ],
    [
      "in two parts, the first in a short line after a gap",
      (call) => {
        call.print("one\n")
        // More than waits for one update, and nearly all of it is colors.
        call.print("\u001b[0m".repeat(40_000) + secret.slice(0, 12))
        call.pass(1000)
        call.print(`${secret.slice(12)}\nnext\n`)
      },
    ],
    [
      "in two parts, the first with a slash after a long word and a gap",
      (call) => {
        call.print("\u001b[0m".repeat(40_000), { cut: true })
        call.print("z".repeat(2000) + secret.slice(0, 8))
        call.pass(1000)
        call.print(`${secret.slice(8)}\nnext\n`)
      },
    ],
    [
      "in a URL, at each place of a cut, in one line with no end",
      (call) => {
        const url = `https://me:${password}@example.com/a `
        for (let step = 0; step < 60; step++) {
          call.print(url.repeat(220) + "z".repeat(step))
          call.pass(1000)
        }
        call.print("next\n")
      },
    ],
    [
      "in a URL, at each place of a cut, in one line with no space",
      (call) => {
        const url = `https://me:${password}@example.com/a,`
        for (let step = 0; step < 60; step++) {
          call.print(url.repeat(220) + "z".repeat(step))
          call.pass(1000)
        }
        call.print("next\n")
      },
    ],
    whole(
      "with a saved cursor and a one-byte color in it",
      "maple77-birch-oak",
      "maple\u001b777\u001b8-bi\u009b31mrch\u001b=-oak\u001b>",
    ),
    [
      "with a device string in it, in two parts",
      (call) => {
        call.print(`${secret.slice(0, 12)}\u001bP1$r0`)
        call.pass(1000)
        call.print(`m\u001b\\${secret.slice(12)}\nnext\n`)
      },
    ],
    [
      "in a URL that starts in a long terminal title",
      (call) => {
        call.print(`\u001b]0;${"t".repeat(2000)}https:`)
        call.pass(1000)
        call.print(`//me:${password}@example.com/a\nnext\n`)
      },
    ],
    whole(
      "of two lines, with a progress line over the first one",
      "maple77-birch\noak-willow-91",
      "maple77-birch\r50%\noak-willow-91",
    ),
    [
      "in a URL",
      (call) => {
        call.print("clone https://me:pass")
        call.pass(1000)
        call.print("word-hunter2-@example.com/a\nnext\n")
      },
    ],
  ]
  for (const [name, run, token = secret] of parts) {
    const call = start(token)
    run(call)
    call.pass(1000)
    // Each state of the page, and not only the last one.
    const all = call
      .deltas()
      .map((one) => one.text)
      .join("")
    for (const hidden of [token.replaceAll("\r", ""), password]) {
      for (let at = 0; at + 7 <= hidden.length; at++) {
        expect(all, name).not.toContain(hidden.slice(at, at + 7))
      }
    }
    expect(call.page(), name).toContain("next")
  }
})

/** The final output that the store gets for what a command printed. */
function stored(output: string, token = secret, other = "") {
  process.env["LIVE_TEST_TOKEN"] = token
  process.env["LIVE_TEST_KEY"] = other
  const record = recordingSink()
  const timers = { set: () => null, clear() {} }
  const call = { step: 1, toolUseId: "c1", isError: false } as const
  liveOutputSink(record.sink, timers).event("t1", {
    type: "tool.result",
    ...call,
    output,
  })
  const [first] = record.calls
  if (first?.kind !== "event" || first.event.type !== "tool.result") {
    throw new Error("The sink gave no result.")
  }
  return first.event.output
}

// Bug: the live output hid a key of the environment, and the end of the
// command then put the key in the thread and in the store.
test("no secret shows in the final output", () => {
  const rows: [string, string, string, string?, string?][] = [
    [
      "as it is",
      `KEY=${secret}\n\u001b[1mPORT\u001b[m=4\n`,
      "KEY=[redacted]\n\u001b[1mPORT\u001b[m=4\n",
    ],
    [
      "in a URL",
      `https://me:${password}@example.com/a`,
      "https://me:[redacted]@example.com/a",
    ],
    [
      "that starts with another secret, with a color in it",
      "\u001b[31mdemo-id-4471\u001b[m.q8Zr2LmWx7TvPk\nend",
      "\u001b[31m[redacted]\nend",
      "demo-id-4471.q8Zr2LmWx7TvPk",
      "demo-id-4471",
    ],
    [
      "that overlaps another secret, with a color in it",
      "a-birch-4471\u001b[m-oak-9182 b",
      "[redacted] b",
      "birch-4471-oak-9182",
      "a-birch-4471",
    ],
    [
      "with colors in it",
      "KEY=hunter2/\u001b[31mhunter2\u001b(B\u001b[m-hunter2\nend",
      "KEY=[redacted]\nend",
    ],
    [
      "with a saved cursor, a device string and a one-byte color in it",
      "hun\u001b7ter2/\u001bP1$r0m\u001b\\hunter2\u001bc-hun\u009b31mter2\nend",
      "[redacted]\nend",
    ],
    [
      "with a title in it, in JSON",
      String.raw`{"o":"hunter2/\u001b]0;t\u001b\\hunter2-hunter2"}`,
      '{"o":"[redacted]"}',
    ],
    [
      "with a one-byte color in it, in JSON",
      String.raw`{"o":"hunter2/\u009b31mhunter2-hunter2"}`,
      '{"o":"[redacted]"}',
    ],
    [
      "with colors, under a progress line",
      "hunter2/\u001b[31mhunter2-hunter2\r50%\nend",
      "[redacted]\r50%\nend",
    ],
    [
      "of two lines, with a progress line over the first one",
      "maple77-birch\r50%\noak-willow-91\nend",
      "[redacted]\r50%\n[redacted]\nend",
      "maple77-birch\noak-willow-91",
    ],
    [
      "with colors, in JSON",
      String.raw`{"o":"hunter2/\u001b[31mhunter2-hunter2"}`,
      '{"o":"[redacted]"}',
    ],
    [
      "with a quote and a line end, in JSON",
      String.raw`{"o":"maple\"77\r\nbirch"}`,
      '{"o":"[redacted]"}',
      'maple"77\r\nbirch',
    ],
    [
      "that loses its start at a cut of OpenCode",
      `...\n\n${secret.slice(4)}\nend`,
      "...\n\n[redacted]\nend",
    ],
    [
      "at both sides of a cut of Claude Code",
      `a ${secret.slice(0, 9)}\n[… 9 KB omitted …]\n${secret.slice(9)} b`,
      "a [redacted]\n[… 9 KB omitted …]\n[redacted] b",
    ],
    [
      "at both sides of a cut in a failed command of Claude Code, and at its end",
      `a ${secret.slice(0, 9)}\n\n... [42 characters truncated] ...\n\n${secret.slice(9)} b ${secret.slice(0, 9)}`,
      "a [redacted]\n\n... [42 characters truncated] ...\n\n[redacted] b [redacted]",
    ],
    [
      "that loses its start in a command of Claude Code that runs too long",
      `[… earlier output omitted; full output: /tmp/b1.output]\n${secret.slice(9)} b`,
      "[… earlier output omitted; full output: /tmp/b1.output]\n[redacted] b",
    ],
    [
      "at both sides of a cut of Codex",
      `a ${secret.slice(0, 9)}…42 chars truncated…${secret.slice(9)} b`,
      "a [redacted]…42 chars truncated…[redacted] b",
    ],
    [
      "at both sides of a cut that Codex stores",
      `a ${secret.slice(0, 9)}\n... command output truncated for persistence ...\n${secret.slice(9)} b`,
      "a [redacted]\n... command output truncated for persistence ...\n[redacted] b",
    ],
    [
      "at both sides of a cut in a tool of OpenCode",
      `a ${secret.slice(0, 9)}\n\n... output truncated; full content saved to /tmp/t.1 ...\n\n${secret.slice(9)} b`,
      "a [redacted]\n\n... output truncated; full content saved to /tmp/t.1 ...\n\n[redacted] b",
    ],
    [
      "that loses its start in a tool of OpenCode",
      `...42 bytes truncated...\n\nThe tool call succeeded but the output was truncated. Full output saved to: /tmp/t\nUse Grep.\n\n${secret.slice(9)} b`,
      "...42 bytes truncated...\n\nThe tool call succeeded but the output was truncated. Full output saved to: /tmp/t\nUse Grep.\n\n[redacted] b",
    ],
  ]
  for (const [name, output, clean, token, other] of rows) {
    expect(stored(output, token, other), name).toBe(clean)
  }
})

// Bug: Codex repeats a key in the error that ends its turn, and the thread
// shows that error.
test("the error of a turn holds no secret", () => {
  const { sink, ended } = start()
  sink.ended("t1", { result: { ...stoppedResult, errors: [`bad ${secret}`] } })
  expect(ended()).toEqual(["bad [redacted]"])
})

// Bug: a long run of the one character of a secret stopped the runner for more
// than half a second at each update.
test("a long run of one secret character takes no time", () => {
  const call = start("z".repeat(20))
  const from = performance.now()
  for (let at = 0; at < 4; at++) {
    call.print("z".repeat(125_000), { replace: true })
    call.pass(10_000)
  }
  expect(performance.now() - from).toBeLessThan(1000)
})

// Bug: an output with many cut marks stopped the runner for seconds, when a
// secret repeats one character.
test("many cuts in an output take no time", () => {
  const lines = `${"a".repeat(20)}\n[… 9 KB omitted …]\n`.repeat(12_000)
  const from = performance.now()
  const output = stored(lines, "a".repeat(4096))
  expect(performance.now() - from).toBeLessThan(500)
  expect(output).not.toContain("aaaaaa")
})

// Bug: a progress bar shows each of its states in one long line, and colors
// show as codes.
test("a progress bar shows its last state, with no codes", () => {
  const call = start()
  call.print("\u001b[32mget 漢字 🎉\u001b[0m\r\n")
  for (let at = 1; at <= 40; at++) {
    call.print(`\r${at}%`)
    call.pass(100)
  }
  call.pass(1000)
  expect(call.page()).toBe("get 漢字 🎉\n40%")
  expect(call.deltas().some((one) => one.cut)).toBe(false)
  call.print("\r\ndone\n")
  call.pass(1000)
  expect(call.page()).toBe("get 漢字 🎉\n40%\ndone\n")
})

// Bug: a bar that clears its line, and then waits, shows as "10%20%".
test("a progress bar that clears its line shows its last state", () => {
  const call = start()
  for (const part of ["10%", "\r\u001b[K", "20%", "\r\u001b[K", "30%"]) {
    call.print(part)
    call.pass(1000)
  }
  expect(call.page()).toBe("30%")
})

// Bug: a line with no end and no place to cut it stands still, and nothing
// says that more comes.
test("a line that cannot show says that its rest comes later", () => {
  const call = start()
  call.print("one\n")
  call.pass(1000)
  for (let at = 0; at < 10; at++) {
    call.print(`https://${"ab,".repeat(10_000)}`)
    call.pass(10_000)
  }
  expect(call.page()).toStartWith("one\n")
  expect(call.deltas().at(-1)).toMatchObject({ text: "", last: true })
  call.print("\nnext\n")
  call.pass(1000)
  expect(call.page()).toBe("next\n")
  expect(call.deltas().at(-1)?.last).toBeUndefined()
})

// Bug: an agent that sends only the end of the output gives no more of it, so
// the text stood still for the rest of the command, and nothing said so.
test("an end with no safe start says that its rest comes later", () => {
  const call = start()
  call.print("one\n")
  call.pass(1000)
  call.print(".".repeat(8192), { cut: true })
  call.pass(1000)
  expect(call.page()).toBe("one\n")
  expect(call.deltas().at(-1)).toMatchObject({ text: "", last: true })
  call.print(`${".".repeat(8000)}\nnext\n`, { cut: true })
  call.pass(1000)
  expect(call.page()).toBe("next\n")
  expect(call.deltas().at(-1)?.last).toBeUndefined()
})

// Bug: a base64 of a large file is one line, so the live output stays empty.
test("a line with no end shows its last part", () => {
  const call = start()
  for (let at = 0; at < 100; at++) {
    call.print(`${at}`.padStart(1000, "a"))
    call.pass(1000)
  }
  expect(call.page().endsWith("a99")).toBe(true)
  expect(call.page().length).toBeGreaterThan(5000)
})

// Bug: a progress bar that wrote more than waits for one update stays empty
// until its line ends.
test("a progress bar shows again after a gap", () => {
  const call = start()
  call.print("get\n")
  for (let at = 0; at < 20_000; at++) call.print(`\r${at} of 20000`)
  call.pass(1000)
  expect(call.page()).toBe("19999 of 20000")
})

// Bug: a late timer opens the output of a call again after its result, or a
// stop loses the last lines that a command printed.
test("the end of a call sends what waits only when no result has it", () => {
  const end = {
    type: "step.end",
    step: 1,
    kind: "tool",
    durationMs: 1,
  } as const
  const done = start()
  done.print("one\n")
  done.print("two\n")
  done.sink.event("t1", {
    type: "tool.result",
    step: 1,
    toolUseId: "c1",
    isError: false,
    output: "one\ntwo\n",
  })
  done.sink.event("t1", { ...end, status: "done" })
  done.pass(1000)
  expect(done.page()).toBe("one\n")

  const stopped = start()
  stopped.print("one\n")
  stopped.print("two\n")
  stopped.sink.event("t1", { ...end, status: "stopped" })
  expect(stopped.page()).toBe("one\ntwo\n")
})
