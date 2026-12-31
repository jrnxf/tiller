// The network of the phone. React Native's own `fetch` gives no stream, so
// each request goes through the one of Expo. A stream that is silent for too
// long fails here, as in the web app, and its reader opens it again.
//
// On iOS the one of Expo drops `cache: "no-store"`. The module TillerNetwork
// (modules/tiller-network) gives the app a cache with no disk, so an
// attachment of a machine does not stay on the phone.
import { makeDoorFetch, type WithBody } from "@shared/machine/door-fetch"
import { fetch } from "expo/fetch"

import type { Fetch } from "@jrnxf/tiller/chat/client"

/** The answer of Expo with another body. `Response` here takes no stream. */
const withBody: WithBody = (response, body) =>
  new Proxy(response, {
    get(target, name) {
      if (name === "body") return body
      const value: unknown = Reflect.get(target, name, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })

const send: Fetch = async (input, init) => {
  const response: unknown = await fetch(input, init)
  // It has each part of a `Response` that the app reads, under its own type.
  return response as Response
}

export const network: Fetch = makeDoorFetch(send, withBody)
