// Which requests the page shares: a table from a request to its key
// and the kind of its replay cache. A key is the method, the path and the
// query, so two asks for the same stream share one request. Each other
// request goes to the network as before.

/** How a late asker catches up on a shared stream (./replay). */
export type StreamKind = "list" | "log"

export type StreamRoute = {
  /** The method, the path and the query. */
  key: string
  kind: StreamKind
  /** The URL of the shared request. */
  url: string
}

const tailPath = /^\/v1\/threads\/[^/]+\/events$/

function kindOf(url: URL): StreamKind | null {
  const query = url.searchParams
  if (url.pathname === "/v1/threads/events") {
    if (query.size === 0) return "list"
    return query.size === 1 && query.get("archived") === "only" ? "list" : null
  }
  if (tailPath.test(url.pathname)) {
    return query.size === 1 && query.get("tail") === "0" ? "log" : null
  }
  return null
}

/**
 * The route of a request of the page at `origin`, or null for a request the
 * page does not share: another method, another origin, or a path or a query
 * not in the table.
 */
export function routeOf(
  origin: string,
  input: string,
  method = "GET",
): StreamRoute | null {
  if (method.toUpperCase() !== "GET") return null
  let url: URL
  try {
    url = new URL(input, origin)
  } catch {
    return null
  }
  if (url.origin !== new URL(origin).origin) return null
  const kind = kindOf(url)
  if (kind === null) return null
  return { key: `GET ${url.pathname}${url.search}`, kind, url: url.href }
}
