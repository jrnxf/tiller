import {
  initialThreadLog,
  reduceThreadLog,
  wholeFiles,
  withWholeText,
} from "@jrnxf/tiller/chat/client"
import { SessionGoneError } from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"

import { createFakeSource } from "./fake-source"
import { entryLimit, LOG_TEXT } from "./fake-source/fixtures/entry-limit"
import { makeProtocolClient, ProtocolError } from "./protocol-client"

import type { Body } from "./fake-source/fixtures/lines"

function answer(status: number, body: unknown) {
  return makeProtocolClient(async () => Response.json(body, { status }))
    .thread("t1")
    .subscribe(null, new AbortController().signal)
    [Symbol.asyncIterator]()
    .next()
}

describe("the stream of a thread", () => {
  // Bug: any 404 of a stream read as "the thread is gone", so a wrong path
  // or a proxy answer closed the thread for good.
  test("only thread_unknown means the thread is gone", async () => {
    await expect(
      answer(404, { code: "thread_unknown", message: "No such thread." }),
    ).rejects.toBeInstanceOf(SessionGoneError)
    const other = await answer(404, {
      code: "not_found",
      message: "No such path.",
    }).catch((error: unknown) => error)
    expect(other).toBeInstanceOf(ProtocolError)
    expect(other).not.toBeInstanceOf(SessionGoneError)
  })
})

describe("the icon of a repository", () => {
  const read = (answer: () => Response) =>
    makeProtocolClient(async () => answer()).repositoryIcon(
      "owner/name",
      new AbortController().signal,
    )

  // Bug: an added machine that is not honest sends a page as the icon, and the
  // blob URL then opens as a page of tiller. Or it sends bytes with no end, and
  // the tab runs out of memory.
  test("a page or an endless file of a machine shows as its icon", async () => {
    const page = await read(
      () =>
        new Response("<script>alert(1)</script>", {
          headers: { "content-type": "text/html" },
        }),
    )
    expect(page?.type).toBe("image/svg+xml")

    let sent = 0
    const endless = await read(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              sent += 64 * 1024
              controller.enqueue(new Uint8Array(64 * 1024))
            },
          }),
        ),
    )
    expect(endless).toBeNull()
    expect(sent).toBeLessThan(1024 * 1024)
  })
})

describe("the whole text of a cut", () => {
  // Bug: a tool output that the runner cut over the entry limit shows only
  // its cut text, though the runner keeps the whole text in a file.
  test("a cut output never shows its whole text", async () => {
    const source = createFakeSource({ fixtures: [entryLimit] })
    const client = makeProtocolClient((request) => source.fetch(request))
    const log = entryLimit.lines.reduce((all, line, index) => {
      const event: Body = {
        ...line.event,
        seq: index + 1,
        loggedAt: index,
        turnId: line.turn,
      }
      return reduceThreadLog(all, {
        type: "frame",
        frame: { type: "event", cursor: `log:${index + 1}`, event },
      })
    }, initialThreadLog())
    const steps = [...log.turns.values()].flatMap((view) => view.steps)
    const test = steps.find((step) => step.toolName === "Bash")
    const edit = steps.find((step) => step.toolName === "Edit")
    if (test === undefined || edit === undefined) throw new Error("no calls")

    const files = wholeFiles(test, "output") ?? []
    expect(files).toHaveLength(1)
    const texts = new Map(
      await Promise.all(
        files.map(
          async (file) => [file, await client.attachmentText(file)] as const,
        ),
      ),
    )
    expect(withWholeText(test, "output", texts).output).toBe(LOG_TEXT)
    expect(test.output?.length).toBeLessThan(LOG_TEXT.length)
    // A cut with no file has no action.
    expect(wholeFiles(edit, "input")).toBeNull()
  })
})
