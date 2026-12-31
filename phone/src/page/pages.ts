// The web pages of a machine that open in the app, and the way out of them.

export type PageName = "automations" | "board" | "usage" | "review"

/** The pages in the menu of Home. The review of a thread is in its own menu. */
export const homePages = [
  {
    page: "automations",
    id: "open-automations",
    title: "Automations",
    icon: "calendar.badge.clock",
  },
  {
    page: "board",
    id: "open-board",
    title: "Board",
    icon: "rectangle.3.group",
  },
  { page: "usage", id: "open-usage", title: "Usage", icon: "chart.bar" },
] as const

/** Null for a page that the app does not have: a link from outside names it. */
export function pageOf(
  page: string,
  thread: string | undefined,
): { name: PageName; title: string; path: string } | null {
  switch (page) {
    case "automations":
      return { name: "automations", title: "Automations", path: "/automations" }
    case "board":
      return { name: "board", title: "Board", path: "/board" }
    case "usage":
      return { name: "usage", title: "Usage", path: "/?settings=usage" }
    case "review":
      return thread === undefined
        ? null
        : {
            name: "review",
            title: "Review",
            path: `/threads/${encodeURIComponent(thread)}/review`,
          }
    default:
      return null
  }
}

/**
 * Where the app goes when the page goes to an address that the app has a
 * screen of its own for. `leave`: the page is done, so its screen closes.
 */
export type WayOut =
  | { to: "leave" }
  | { to: "new-thread" }
  | { to: "thread"; thread: string }

/** `reviewed`: the thread under this screen. Null: the page stays. */
export function wayOut(
  url: string,
  reviewed: string | undefined,
): WayOut | null {
  const { pathname, searchParams } = new URL(url)
  // Usage is a dialog over the first page of the web app.
  if (pathname === "/")
    return searchParams.has("settings") ? null : { to: "leave" }
  if (pathname === "/threads/new") return { to: "new-thread" }
  const id = /^\/threads\/([^/]+)\/?$/.exec(pathname)?.[1]
  if (id === undefined) return null
  let thread: string
  try {
    thread = decodeURIComponent(id)
  } catch {
    // A broken escape names no thread. The web app says so in the page.
    return null
  }
  return thread === reviewed ? { to: "leave" } : { to: "thread", thread }
}
