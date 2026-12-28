import { describe, expect, test } from "bun:test"

import { ApiRequestError, createClient } from "./client"

type Seen = { url: string; init: RequestInit | undefined }

function fakeFetch(response: () => Response) {
  const seen: Seen[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), init })
    return response()
  }) as typeof fetch
  return { fetcher, seen }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

describe("api client", () => {
  test("a GET reads JSON and sends no body or content type", async () => {
    const { fetcher, seen } = fakeFetch(() => jsonResponse({ agents: [] }))
    const client = createClient(fetcher)
    expect(await client.get("/v1/agents")).toEqual({ agents: [] })
    expect(seen[0]?.url).toBe("/v1/agents")
    expect(seen[0]?.init?.method).toBe("GET")
    expect(seen[0]?.init?.credentials).toBe("same-origin")
    expect(seen[0]?.init?.body).toBeUndefined()
    const headers = new Headers(seen[0]?.init?.headers)
    expect(headers.get("Content-Type")).toBeNull()
  })

  test("a POST sends JSON with the content type, same origin", async () => {
    const { fetcher, seen } = fakeFetch(() => jsonResponse({ ok: 1 }, 201))
    const client = createClient(fetcher)
    await client.post("/v1/runs", { agentId: "echo", input: "alpha" })
    const init = seen[0]?.init
    expect(init?.method).toBe("POST")
    expect(init?.credentials).toBe("same-origin")
    expect(new Headers(init?.headers).get("Content-Type")).toBe(
      "application/json",
    )
    expect(init?.body).toBe('{"agentId":"echo","input":"alpha"}')
    // A POST with no body still sends the content type.
    await client.post("/v1/runs/x/cancel")
    expect(new Headers(seen[1]?.init?.headers).get("Content-Type")).toBe(
      "application/json",
    )
  })

  test("the error body becomes a typed error", async () => {
    const { fetcher } = fakeFetch(() =>
      jsonResponse({ code: "not_found", message: 'No run with id "x".' }, 404),
    )
    const error = await createClient(fetcher)
      .get("/v1/runs/x")
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiRequestError)
    const typed = error as ApiRequestError
    expect(typed.code).toBe("not_found")
    expect(typed.status).toBe(404)
    expect(typed.message).toBe('No run with id "x".')
  })

  test("a body that is not the error shape maps to internal", async () => {
    const { fetcher } = fakeFetch(
      () => new Response("<html>bad gateway</html>", { status: 502 }),
    )
    const error = (await createClient(fetcher)
      .get("/v1/agents")
      .catch((caught: unknown) => caught)) as ApiRequestError
    expect(error).toBeInstanceOf(ApiRequestError)
    expect(error.code).toBe("internal")
    expect(error.status).toBe(502)
    // A success status with a body that is not JSON is the same error.
    const { fetcher: ok } = fakeFetch(
      () => new Response("nope", { status: 200 }),
    )
    const bad = (await createClient(ok)
      .get("/v1/agents")
      .catch((caught: unknown) => caught)) as ApiRequestError
    expect(bad.code).toBe("internal")
  })

  test("a network failure maps to the network code", async () => {
    const fetcher = (async () => {
      throw new TypeError("Failed to fetch")
    }) as unknown as typeof fetch
    const error = (await createClient(fetcher)
      .get("/v1/agents")
      .catch((caught: unknown) => caught)) as ApiRequestError
    expect(error).toBeInstanceOf(ApiRequestError)
    expect(error.code).toBe("network")
    expect(error.status).toBe(0)
  })
})
