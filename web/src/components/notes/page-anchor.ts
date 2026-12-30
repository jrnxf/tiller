// The page anchor of a pick (notes spec 5.5, issue 07). The page frame
// knows which page it shows. The checked pick of the page layer
// (page-messages.ts) gives the part of the page.

import type { PageAnchor } from "@jrnxf/tiller/chat/protocol"

import type { PagePick } from "./page-messages"

/**
 * The page of a page frame: an agent page by its attachment, or the fenced
 * block `block` (from 0) of the message of entry `seq`, counted as the
 * runner counts it (`fencedBlock` of runner/notes/prompt.ts).
 */
export type PageRef = PageAnchor["page"]

/**
 * The anchor of a checked pick. The message check holds the caps of the
 * notes spec (NOTE_LIMITS), so the anchor fits them too.
 */
export function pageAnchorOf(page: PageRef, pick: PagePick): PageAnchor {
  return pick.kind === "text"
    ? {
        kind: "page",
        page,
        selector: pick.selector,
        tag: pick.tag,
        quote: pick.quote,
        prefix: pick.prefix,
        suffix: pick.suffix,
      }
    : {
        kind: "page",
        page,
        selector: pick.selector,
        tag: pick.tag,
        ...(pick.label === "" ? {} : { label: pick.label }),
        ...(pick.more === undefined ? {} : { more: pick.more }),
      }
}

/** The copy of a pick that the note popover shows: always plain text. */
export function pickCopy(pick: PagePick): string {
  if (pick.kind === "text") return pick.quote
  const name = pick.label === "" ? `<${pick.tag}>` : pick.label
  const more = pick.more?.length ?? 0
  return more === 0 ? name : `${name} (and ${more} more)`
}
