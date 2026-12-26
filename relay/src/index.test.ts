// The relay (M2 spec 4.3), with a queue in memory. Each test names the bug
// that it catches.

import { describe, expect, spyOn, test } from "bun:test"

// The signature of the service. The relay must take what the service takes.
import { signBody } from "../../platform/triggers/webhook"
import relay, { type Env, type RelayMessage } from "./index"

const secret = "relay-test-secret"
const limit = 64 * 1024
const url = "https://relay.example.com/tiller/ci-triage"
const text = new TextEncoder()

function setup(overrides: Partial<Env> = {}) {
  const messages: RelayMessage[] = []
  const contentTypes: string[] = []
  const env: Env = {
    QUEUE: {
      send: async (message, options) => {
        messages.push(message)
        contentTypes.push(options.contentType)
      },
    },
    WEBHOOK_SECRET_CI_TRIAGE: secret,
    ...overrides,
  }
  return { env, messages, contentTypes }
}

// A delivery as GitHub sends it. A header of `null` is left out.
function delivery(
  options: {
    url?: string
    body?: Uint8Array
    headers?: Record<string, string | null>
  } = {},
) {
  const body = options.body ?? text.encode('{"action":"completed"}')
  const headers = new Headers()
  const all = {
    "content-type": "application/json",
    "x-hub-signature-256": signBody(secret, body),
    "x-github-delivery": "delivery-1",
    ...options.headers,
  }
  for (const [name, value] of Object.entries(all)) {
    if (value !== null) headers.set(name, value)
  }
  return new Request(options.url ?? url, { method: "POST", headers, body })
}

// A body with no declared length, in chunks of 16 KiB. `sent` counts the
// chunks that the reader asked for.
function streamed(chunks: number) {
  const count = { sent: 0 }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (count.sent === chunks) return controller.close()
      count.sent += 1
      controller.enqueue(new Uint8Array(16 * 1024))
    },
  })
  return { stream, count }
}

describe("route", () => {
  // Bug: the relay answers a second path or method, or an id spelled with `_`
  // or capitals borrows the secret of another agent.
  test.each([
    ["GET", "/tiller/ci-triage"],
    ["PUT", "/tiller/ci-triage"],
    ["POST", "/"],
    ["POST", "/tiller"],
    ["POST", "/tiller/"],
    ["POST", "/tiller/ci-triage/"],
    ["POST", "/tiller/ci-triage/extra"],
    ["POST", "/hooks/ci-triage"],
    ["POST", "/api/tiller/ci-triage"],
    ["POST", "/tiller/event_watcher"],
    ["POST", "/tiller/Event-Watcher"],
  ])("answers 404 to %s %s", async (method, path) => {
    const { env, messages } = setup()
    const signed = delivery()
    const response = await relay.fetch(
      new Request(`https://relay.example.com${path}`, {
        method,
        headers: signed.headers,
        body: method === "GET" ? undefined : await signed.arrayBuffer(),
      }),
      env,
    )
    expect(response.status).toBe(404)
    expect(messages).toEqual([])
  })
})

describe("content type", () => {
  // Bug: a form body goes into the queue, and the service rejects it later,
  // after GitHub already saw a success.
  test.each([null, "application/x-www-form-urlencoded", "text/plain"])(
    "answers 415 to the type %p",
    async (type) => {
      const { env, messages } = setup()
      const response = await relay.fetch(
        delivery({ headers: { "content-type": type } }),
        env,
      )
      expect(response.status).toBe(415)
      expect(messages).toEqual([])
    },
  )

  // Bug: a sender that adds a charset gets a 415 for every delivery.
  test("takes a JSON type with a parameter", async () => {
    const { env } = setup()
    const response = await relay.fetch(
      delivery({
        headers: { "content-type": "Application/JSON; charset=utf-8" },
      }),
      env,
    )
    expect(response.status).toBe(202)
  })
})

describe("size", () => {
  // Bug: the relay reads a body that says it is too large.
  test("answers 413 to a declared length above 64 KiB", async () => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({ headers: { "content-length": String(limit + 1) } }),
      env,
    )
    expect(response.status).toBe(413)
    expect(messages).toEqual([])
  })

  // Bug: a sender that declares no length gets a large body into the queue.
  test("answers 413 to one counted byte above 64 KiB", async () => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({ body: new Uint8Array(limit + 1) }),
      env,
    )
    expect(response.status).toBe(413)
    expect(messages).toEqual([])
  })

  // Bug: the relay reads a whole large body into memory before it refuses it.
  test("stops the read at the limit", async () => {
    const { env } = setup()
    const { stream, count } = streamed(1024)
    const response = await relay.fetch(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
      }),
      env,
    )
    expect(response.status).toBe(413)
    // 4 chunks fit. A stream can hold a few more than the reader took.
    expect(count.sent).toBeLessThan(10)
  })

  // Bug: a delivery at the limit is refused, so the relay is stricter than the
  // route of the service.
  test("takes a body of exactly 64 KiB that arrives in chunks", async () => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      new Request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signBody(secret, new Uint8Array(limit)),
          "x-github-delivery": "delivery-1",
        },
        body: streamed(4).stream,
      }),
      env,
    )
    expect(response.status).toBe(202)
    expect(Buffer.from(messages[0]?.body ?? "", "base64")).toHaveLength(limit)
  })
})

describe("signature", () => {
  const body = text.encode('{"action":"completed"}')

  // Bug: an unsigned or forged request gets into the queue.
  test.each([
    ["no signature", null],
    ["a signature of another secret", signBody("other-secret", body)],
    ["a signature of another body", signBody(secret, text.encode("{}"))],
    ["no sha256= prefix", signBody(secret, body).slice("sha256=".length)],
    ["a short digest", signBody(secret, body).slice(0, -2)],
    ["a long digest", `${signBody(secret, body)}00`],
    ["a digest that is not hex", `sha256=${"z".repeat(64)}`],
  ])("answers 401 to %s", async (_name, signature) => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({ body, headers: { "x-hub-signature-256": signature } }),
      env,
    )
    expect(response.status).toBe(401)
    expect(messages).toEqual([])
  })

  // Bug: a stranger learns which agent ids exist, because the answer for an
  // agent with a secret differs from the answer for one without.
  test("gives one answer to an agent with and without a secret", async () => {
    const { env, messages } = setup({ WEBHOOK_SECRET_EMPTY: "" })
    const answers = []
    for (const id of ["ci-triage", "no-such-agent", "empty"]) {
      const response = await relay.fetch(
        delivery({
          url: `https://relay.example.com/tiller/${id}`,
          headers: { "x-hub-signature-256": signBody("guess", body) },
        }),
        env,
      )
      answers.push({
        status: response.status,
        headers: [...response.headers],
        body: await response.text(),
      })
    }
    expect(answers[0]?.status).toBe(401)
    expect(answers[1]).toEqual(answers[0]!)
    expect(answers[2]).toEqual(answers[0]!)
    expect(messages).toEqual([])
  })

  // Bug: the secret of one agent signs the deliveries of another.
  test("takes only the secret of the agent in the path", async () => {
    const { env } = setup({ WEBHOOK_SECRET_OTHER_AGENT: "second-secret" })
    const to = (signedWith: string) =>
      relay.fetch(
        delivery({
          url: "https://relay.example.com/tiller/other-agent",
          body,
          headers: { "x-hub-signature-256": signBody(signedWith, body) },
        }),
        env,
      )
    expect((await to(secret)).status).toBe(401)
    expect((await to("second-secret")).status).toBe(202)
  })

  // Bug: a sender with the header names of V1 gets a 401.
  test("reads x-signature-256 when the GitHub header is absent", async () => {
    const { env } = setup()
    const response = await relay.fetch(
      delivery({
        body,
        headers: {
          "x-hub-signature-256": null,
          "x-signature-256": signBody(secret, body),
        },
      }),
      env,
    )
    expect(response.status).toBe(202)
  })

  // Bug: a wrong GitHub signature passes because a second header is right.
  test("ignores x-signature-256 when the GitHub header is there", async () => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({
        body,
        headers: {
          "x-hub-signature-256": signBody("other-secret", body),
          "x-signature-256": signBody(secret, body),
        },
      }),
      env,
    )
    expect(response.status).toBe(401)
    expect(messages).toEqual([])
  })

  // Bug: an unsigned request learns the other rules of the relay.
  test("checks the signature before the delivery id", async () => {
    const { env } = setup()
    const response = await relay.fetch(
      delivery({
        headers: { "x-hub-signature-256": null, "x-github-delivery": null },
      }),
      env,
    )
    expect(response.status).toBe(401)
  })
})

describe("delivery id", () => {
  // Bug: a message with no usable id reaches the service, which cannot stop a
  // repeat of it.
  test.each([
    ["no id", null],
    ["an empty id", ""],
    ["an id of 201 characters", "d".repeat(201)],
  ])("answers 400 to %s", async (_name, id) => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({ headers: { "x-github-delivery": id } }),
      env,
    )
    expect(response.status).toBe(400)
    expect(messages).toEqual([])
  })

  // Bug: the relay refuses an id that the service takes.
  test("takes an id of 200 characters, in x-delivery-id too", async () => {
    const { env, messages } = setup()
    const response = await relay.fetch(
      delivery({
        headers: {
          "x-github-delivery": null,
          "x-delivery-id": "d".repeat(200),
        },
      }),
      env,
    )
    expect(response.status).toBe(202)
    expect(messages[0]?.headers["x-delivery-id"]).toBe("d".repeat(200))
  })
})

describe("queue", () => {
  // Bug: the relay says success for an event that it lost, so GitHub shows it
  // as delivered.
  test("answers 503 when the queue refuses the message", async () => {
    const { env } = setup({
      QUEUE: { send: () => Promise.reject(new Error("queue refused")) },
    })
    const response = await relay.fetch(delivery(), env)
    expect(response.status).toBe(503)
  })

  // Bug: the service cannot check the message again (the bytes changed, or a
  // header is gone), or a header off the list leaves the relay.
  test("answers 202 and queues the id, time, headers and bytes", async () => {
    const { env, messages, contentTypes } = setup()
    // Every byte value, so a text decode on the way changes the bytes.
    const body = Uint8Array.from({ length: 1024 }, (_, index) => index % 256)
    const signature = signBody(secret, body)
    const before = Date.now()
    const response = await relay.fetch(
      delivery({
        body,
        headers: {
          "x-github-event": "check_suite",
          "x-github-hook-id": "1234",
          authorization: "Bearer unused",
          cookie: "session=unused",
          "user-agent": "GitHub-Hookshot/test",
        },
      }),
      env,
    )
    expect(response.status).toBe(202)
    expect(messages).toHaveLength(1)
    // Bug: the default v8 type gives the service bytes that it cannot parse.
    expect(contentTypes).toEqual(["json"])
    const message = messages[0]!
    expect(message).toEqual({
      agentId: "ci-triage",
      receivedAt: expect.any(String),
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signature,
        "x-github-delivery": "delivery-1",
        "x-github-event": "check_suite",
        "x-github-hook-id": "1234",
      },
      body: Buffer.from(body).toString("base64"),
    })
    expect(Date.parse(message.receivedAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(message.receivedAt)).toBeLessThanOrEqual(Date.now())
  })
})

describe("log", () => {
  // Bug: a body or a signature, which can hold private source, goes into the
  // log of the Worker, mostly on the path of a failure.
  test("writes nothing to the console", async () => {
    const levels = ["log", "info", "warn", "error", "debug", "trace"] as const
    const spies = levels.map((level) => spyOn(console, level))
    try {
      const { env } = setup()
      const refusing = setup({
        QUEUE: { send: () => Promise.reject(new Error("queue refused")) },
      })
      await relay.fetch(delivery(), env)
      await relay.fetch(
        delivery({ headers: { "x-hub-signature-256": "sha256=00" } }),
        env,
      )
      await relay.fetch(delivery(), refusing.env)
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([])
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
