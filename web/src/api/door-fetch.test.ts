import { afterEach, expect, jest, spyOn, test } from "bun:test"

import { doorFetch } from "./door-fetch"

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

test("the page says that my machine is connected after it lost its power", async () => {
  jest.useFakeTimers()
  let sender: ReadableStreamDefaultController<Uint8Array> | undefined
  const door = async (_input: unknown, init?: RequestInit) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          sender = controller
          init?.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          )
        },
      }),
    )
  spyOn(globalThis, "fetch").mockImplementation(door as typeof fetch)
  const response = await doorFetch("/v1/threads/events", {
    headers: { accept: "text/event-stream" },
  })
  const reader = response.body?.getReader()
  const keepalive = new TextEncoder().encode(": keepalive\n\n")

  // A quiet stream that works stays open, also with one late keepalive.
  for (const wait of [15_000, 30_000, 40_000]) {
    const part = reader?.read()
    jest.advanceTimersByTime(wait)
    sender?.enqueue(keepalive)
    expect((await part)?.value).toEqual(keepalive)
  }

  // The power goes: no byte comes, and no one closes the connection.
  const last = reader?.read()
  jest.advanceTimersByTime(50_000)
  expect(last).rejects.toThrow("The machine is silent.")
  await last?.catch(() => undefined)
})
