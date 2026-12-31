import { safeHref } from "@jrnxf/tiller/chat/client"

const OUTSIDE: ReadonlySet<string> = new Set(["http:", "https:", "mailto:"])

/**
 * The address of a link that the phone may open, or null. An agent wrote it.
 * iOS opens an app for each scheme it knows, so only these go through. A link
 * to a file of the thread has no scheme, and the phone has no such file.
 */
export function outsideUrl(link: string): string | null {
  const href = safeHref(link)
  if (href === undefined || !URL.canParse(href)) return null
  const url = new URL(href)
  return OUTSIDE.has(url.protocol) ? url.href : null
}
