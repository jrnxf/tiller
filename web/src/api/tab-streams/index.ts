// The `Fetch` of the app: the shared streams (./routes) go through one
// stream hub of the page, and each other request goes to the network.
import { atDoor } from "../../lib/shell"
import { doorFetch } from "../door-fetch"
import { createStreamHub, type StreamHub } from "./hub"

import type { Fetch } from "@jrnxf/tiller/chat/client"

let hub: StreamHub | null = null

// The hub starts on the first request, so a module that only imports this
// one reads no `window`.
function pageHub(): StreamHub {
  hub ??= createStreamHub({
    fetch: (input, init) =>
      atDoor ? doorFetch(input, init) : fetch(input, init),
    origin: window.location.origin,
  })
  return hub
}

export const tabFetch: Fetch = (input, init) => pageHub().fetch(input, init)
