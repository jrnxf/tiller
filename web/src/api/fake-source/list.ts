// The list of threads (protocol 5.8, thread screens issue 05 item 7):
// `GET /v1/threads` and `GET /v1/threads/events`. A `thread.update` with
// `archived` changes the summary through the log, so the change goes out on
// the events path as the runner sends it. Both paths take `archived`
// (protocol 5.21): from no cursor, only the threads that match it; after a
// cursor, each change, archived or not.
import { matchesArchived, readArchived } from "@jrnxf/tiller/chat/protocol"

import { cursorOf, problem, sse, stream, type FakeModule } from "./http"

import type { ListChange } from "./store"

function message(change: ListChange): string {
  return change.type === "thread"
    ? sse("thread", { type: "thread", summary: change.summary }, change.cursor)
    : sse(
        "thread.gone",
        { type: "thread.gone", thread: change.thread },
        change.cursor,
      )
}

export const listModule: FakeModule = {
  name: "list",
  handle(request, url, store) {
    if (request.method !== "GET") return null
    if (
      url.pathname !== "/v1/threads" &&
      url.pathname !== "/v1/threads/events"
    ) {
      return null
    }
    const archived = readArchived(url.searchParams.get("archived"))
    if (archived === null) {
      return problem(400, "query_invalid", "archived must be exclude or only.")
    }
    if (url.pathname === "/v1/threads") {
      const threads = store
        .summaries()
        .filter((summary) => matchesArchived(summary, archived))
      return Response.json({ threads, next: null })
    }
    const cursor = cursorOf(request, url)
    const { reset, changes } = store.listAfter(cursor)
    const whole = cursor === null || reset
    const first = [
      ...(reset ? [sse("reset", { type: "reset" })] : []),
      ...changes
        .filter(
          (change) =>
            !whole ||
            change.type !== "thread" ||
            matchesArchived(change.summary, archived),
        )
        .map(message),
      sse("live", { type: "live" }),
    ]
    return stream(request, first, (send) =>
      store.subscribeList((change) => send(message(change))),
    )
  },
}
