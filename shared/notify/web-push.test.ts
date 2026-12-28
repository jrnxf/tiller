import { describe, expect, test } from "bun:test"

import { buildPayload, maxPayloadBytes } from "./web-push"

describe("buildPayload", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length
  const origin = "https://app.example.com"
  type Parsed = {
    web_push: number
    notification: { title: string; body: string; navigate: string }
  }
  const parse = (payload: string) => JSON.parse(payload) as Parsed

  // The iPhone (2026-12-09): a tap on a push while the Home Screen app
  // waited in the background brought back the page it showed before, as
  // WebKit runs no notificationclick then. A declarative message opens
  // `navigate` with no service worker, and WebKit refuses a relative one.
  test("is a declarative push message with an absolute navigate URL", () => {
    expect(
      parse(
        buildPayload({ title: "t", body: 'b\n"q"', url: "/runs/1" }, origin),
      ),
    ).toEqual({
      web_push: 8030,
      notification: {
        title: "t",
        body: 'b\n"q"',
        navigate: "https://app.example.com/runs/1",
      },
    })
  })

  test.each([
    ["newlines", "\n"],
    ["emoji", "😀"],
    ["two-byte letters", "é"],
  ])("a long body of %s fits, and the URL stays whole", (_name, unit) => {
    const payload = buildPayload(
      {
        title: "Approval needed: digest",
        body: unit.repeat(20_000),
        url: "/approve/run-1",
      },
      origin,
    )
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const { notification } = parse(payload)
    expect(notification.navigate).toBe(`${origin}/approve/run-1`)
    expect(notification.title).toBe("Approval needed: digest")
  })

  test("the title gives way after the body, and the URL stays whole", () => {
    const payload = buildPayload(
      { title: "\n".repeat(20_000), body: "b".repeat(20_000), url: "/runs/1" },
      origin,
    )
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const { notification } = parse(payload)
    expect(notification.body).toBe("")
    expect(notification.navigate).toBe(`${origin}/runs/1`)
  })

  test("a URL that cannot fit throws", () => {
    expect(() =>
      buildPayload(
        { title: "t", body: "b", url: `/${"u".repeat(5000)}` },
        origin,
      ),
    ).toThrow("URL")
  })
})
