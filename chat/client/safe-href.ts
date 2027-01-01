/**
 * The schemes of react-markdown. Streamdown passes each address through.
 * The schemes that a link in the text of an agent can have. That text is not
 * trusted, so a `javascript:` link and the link of another app must stop here.
 */
const safeSchemes = new Set([
  "http:",
  "https:",
  "irc:",
  "ircs:",
  "mailto:",
  "xmpp:",
])

/**
 * The address of a link when it is safe to open. The URL parser reads the
 * scheme as the browser does: it drops a tab or a newline inside it. An address
 * with no scheme (a path or #anchor) takes the scheme of the base.
 */
export function safeHref(href: string | undefined): string | undefined {
  if (href === undefined || !URL.canParse(href, "https://base.invalid/")) {
    return undefined
  }
  const { protocol } = new URL(href, "https://base.invalid/")
  return safeSchemes.has(protocol) ? href : undefined
}
