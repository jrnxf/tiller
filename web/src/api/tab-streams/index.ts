// The `Fetch` of the app: the shared streams (./routes) go through one
// `SharedStreams` of the page, and each other request goes to the network.
import { atDoor } from "../../lib/shell"
import { doorFetch } from "../door-fetch"
import { createSharedStreams, type SharedStreams } from "./shared-streams"

import type { Fetch } from "@jrnxf/tiller/chat/client"

let streams: SharedStreams | null = null

// They start on the first request, so a module that only imports this
// one reads no `window`.
function pageStreams(): SharedStreams {
  streams ??= createSharedStreams({
    fetch: (input, init) =>
      atDoor ? doorFetch(input, init) : fetch(input, init),
    origin: window.location.origin,
  })
  return streams
}

export const tabFetch: Fetch = (input, init) => pageStreams().fetch(input, init)
