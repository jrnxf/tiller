import { expect, test } from "bun:test"

import { machineFetch, NotSentError } from "./machine-fetch"

const ORIGIN = "https://build.example.com"

/** The `fetch` of machine `one`, and what goes out to its address. */
function open(answer: (path: string) => Response) {
  const sent: { url: string; method: string; init: RequestInit }[] = []
  const calls = { signedOut: 0, replaced: 0 }
  const stop = new AbortController()
  const send = machineFetch({
    send: async (input, init = {}) => {
      init.signal?.throwIfAborted()
      sent.push({ url: input, method: init.method ?? "GET", init })
      return answer(new URL(input).pathname)
    },
    origin: ORIGIN,
    runner: "one",
    credential: "the-bearer",
    stop: stop.signal,
    onSignedOut: () => {
      calls.signedOut += 1
      stop.abort()
    },
    onReplaced: () => (calls.replaced += 1),
  })
  return { send, sent, calls }
}

const info = (id: string) => Response.json({ id, name: "build" })
const post = { method: "POST", body: "{}" }

// The bug: the message for a machine goes to the one that took its address.
test("a machine at the address of another one gets no write", async () => {
  const { send, sent, calls } = open(() => info("two"))
  const answer = await send(`${ORIGIN}/v1/threads/t/commands`, post)
  expect(answer.status).toBe(410)
  expect((await send(`${ORIGIN}/v1/threads`)).status).toBe(410)
  expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET ${ORIGIN}/v1/info`,
  ])
  expect(calls).toEqual({ signedOut: 0, replaced: 1 })
})

// The bug: a page sends the bearer of one machine to another address, or its
// cookie to a machine.
test("a bearer goes to its own machine only, with no cookie", async () => {
  const { send, sent } = open((path) =>
    path === "/v1/info" ? info("one") : Response.json({}),
  )
  const leak = send("https://other.example.com/v1/threads")
  await expect(leak).rejects.toThrow("another machine")
  expect(sent).toEqual([])
  expect((await send(`${ORIGIN}/v1/threads/t/commands`, post)).ok).toBe(true)
  expect(sent.map(({ url }) => url)).toEqual([
    `${ORIGIN}/v1/info`,
    `${ORIGIN}/v1/threads/t/commands`,
  ])
  for (const { init } of sent) {
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer the-bearer",
    )
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
  }
})

// The bug: an app whose device was removed asks the machine again and again.
test("a removed device sends nothing after the first 401", async () => {
  const { send, sent, calls } = open(() =>
    Response.json({ code: "signin_required", message: "" }, { status: 401 }),
  )
  expect((await send(`${ORIGIN}/v1/threads`)).status).toBe(401)
  expect((await send(`${ORIGIN}/v1/threads`)).status).toBe(401)
  expect((await send(`${ORIGIN}/v1/threads/t/commands`, post)).status).toBe(401)
  expect(sent).toHaveLength(1)
  expect(calls).toEqual({ signedOut: 1, replaced: 0 })
})

// The bug: a proxy that asks for its own sign-in unpairs the machine.
test("a 401 of a proxy keeps the machine", async () => {
  const { send, calls } = open(() => new Response("", { status: 401 }))
  expect((await send(`${ORIGIN}/v1/threads`)).status).toBe(401)
  expect(calls).toEqual({ signedOut: 0, replaced: 0 })
})

// The bug: an approval that never left said "It may have your answer already".
test("a write does not leave when the machine has a fault first", async () => {
  const { send, sent } = open(() => new Response("", { status: 503 }))
  const failed = await send(`${ORIGIN}/commands`, post).catch(
    (error: unknown) => error,
  )
  expect(failed).toBeInstanceOf(NotSentError)
  expect(sent.map(({ method }) => method)).toEqual(["GET"])
})
