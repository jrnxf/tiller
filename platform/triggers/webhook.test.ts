import { expect, test } from "bun:test"

import { receiveDelivery, signBody, type SignedDelivery } from "./webhook"

// The bug: with the agents in code gone, a delivery that nobody signed reaches
// the receiver. The tests of webhook-agents.test.ts go with the agents.
test("a delivery with a bad signature reaches the receiver", async () => {
  const taken: SignedDelivery[] = []
  const receivedAt = new Date("2026-01-02T03:04:05Z")
  const body = new TextEncoder().encode(JSON.stringify({ count: 2 }))
  const send = (agentId: string, key: string) =>
    receiveDelivery(
      {
        webhookSecrets: { shop: "shop-secret", closed: "closed-secret" },
        receiverOf: (name) =>
          name === "closed"
            ? undefined
            : {
                signatureHeader: "x-signature-256",
                deliveryIdHeader: "x-delivery-id",
                eventHeader: "x-event",
                receive: async (delivery) => {
                  taken.push(delivery)
                  return { kind: "ignored" }
                },
              },
        log: () => undefined,
      },
      {
        agentId,
        headers: new Headers({
          "x-signature-256": signBody(key, body),
          "x-delivery-id": "d-1",
          "x-event": "pushed",
        }),
        body,
        receivedAt,
      },
    )

  const unauthorized = { kind: "rejected", reason: "unauthorized" }
  expect(await send("shop", "wrong-secret")).toMatchObject(unauthorized)
  // A route with no secret, and a route with no receiver.
  expect(await send("open", "shop-secret")).toMatchObject(unauthorized)
  expect(await send("closed", "closed-secret")).toMatchObject(unauthorized)
  expect(taken).toEqual([])

  expect(await send("shop", "shop-secret")).toEqual({ kind: "ignored" })
  expect(taken).toEqual([
    { deliveryId: "d-1", event: "pushed", body: { count: 2 }, receivedAt },
  ])
})
