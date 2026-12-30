// `GET /v1/info`: what the source is. It takes any protocol version, as the
// app reads the versions here.
import { PROTOCOL_VERSION, sourceInfoSchema } from "@jrnxf/tiller/chat/protocol"

import type { FakeModule } from "./http"

/** The name of the fake runner, as the computer name of a Mac. */
export const FAKE_RUNNER_NAME = "Fake Mac"

export const infoModule: FakeModule = {
  name: "info",
  handle(request, url, store) {
    if (url.pathname !== "/v1/info" || request.method !== "GET") return null
    return Response.json(
      sourceInfoSchema.parse({
        kind: "runner",
        id: store.runner,
        name: FAKE_RUNNER_NAME,
        versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
      }),
    )
  },
}
