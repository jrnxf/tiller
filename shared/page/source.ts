// How the page knows that a runner serves it (no server spec 5.4). The web
// build is the same everywhere, so the door of the runner adds one tag to the
// HTML, and the page reads it before its first request.

/** The name of the tag. */
export const PAGE_SOURCE_META = "tiller-source"

/** The content of the tag in a page from the door of a runner. */
export const PAGE_FROM_RUNNER = "runner"
