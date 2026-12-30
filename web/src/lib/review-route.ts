// The review of a thread in the address (review screen spec 3.1):
// `/threads/<id>/review`, with the view of the changes and the file at the
// top. So Back closes the review, and a link opens it at a file.
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { openThreadId } from "@/lib/thread-views"

import type { ChangesView } from "@jrnxf/tiller/chat/client"

export type ReviewSearch = {
  /** The view of the changes. With none, the first view of the thread. */
  changes?: ChangesView
  /** The path of the file at the top. */
  file?: string
}

export function reviewSearch(search: Record<string, unknown>): ReviewSearch {
  const { changes, file } = search
  return {
    ...(changes === "branch" || changes === "uncommitted" ? { changes } : {}),
    ...(typeof file === "string" && file !== "" ? { file } : {}),
  }
}

const isReview = (pathname: string): boolean =>
  /^\/threads\/[^/]+\/review\/?$/.test(pathname)

// The router gives a new search object on each change of any part of the
// address. A text holds, so a part that reads it draws only when it changes.
const read = (text: string | null): ReviewSearch | null =>
  text === null ? null : reviewSearch(JSON.parse(text))

/**
 * The review of a thread: its place in the address, or null while it is
 * closed, and the ways to open it, to move in it and to close it.
 */
export function useReviewRoute(threadId: string | undefined) {
  const navigate = useNavigate()
  const router = useRouter()
  const text = useRouterState({
    select: ({ location, matches }): string | null => {
      // The location is of the next page from the start of a navigation. The
      // page of this thread is still here then, and keeps its review.
      const at =
        openThreadId(location.pathname) === threadId
          ? location
          : matches.findLast(
              ({ pathname }) => openThreadId(pathname) === threadId,
            )
      return at !== undefined && isReview(at.pathname)
        ? JSON.stringify(reviewSearch(at.search))
        : null
    },
  })
  const review = React.useMemo(() => read(text), [text])
  /** Opens the review over the thread. Back closes it. */
  const open = React.useCallback(
    (search: ReviewSearch = {}) => {
      if (threadId === undefined) return
      void navigate({
        to: "/threads/$threadId/review",
        params: { threadId },
        search: ({ machine, view }) => ({
          ...(machine === undefined ? {} : { machine }),
          ...(view === undefined ? {} : { view }),
          ...search,
        }),
        // The rest of the state stays: the thread under the review draws
        // again from its start when its `openAt` changes.
        state: (state) => ({ ...state, reviewBelow: true }),
      })
    },
    [navigate, threadId],
  )
  /** Changes the place in the review. It adds no step to Back. */
  const move = React.useCallback(
    (search: ReviewSearch) => {
      if (threadId === undefined) return
      void navigate({
        to: "/threads/$threadId/review",
        params: { threadId },
        search: ({ machine, view }) => ({
          ...(machine === undefined ? {} : { machine }),
          ...(view === undefined ? {} : { view }),
          ...search,
        }),
        state: true,
        replace: true,
      })
    },
    [navigate, threadId],
  )
  const close = React.useCallback(() => {
    if (threadId === undefined) return
    // The entry below is the thread, as it was. A review from a link or a
    // reload of another window has none.
    if (router.history.location.state.reviewBelow === true) {
      router.history.back()
      return
    }
    void navigate({
      to: "/threads/$threadId",
      params: { threadId },
      search: ({ machine, view }) => ({
        ...(machine === undefined ? {} : { machine }),
        ...(view === undefined ? {} : { view }),
      }),
      replace: true,
    })
  }, [navigate, router, threadId])
  return { review, open, move, close }
}
