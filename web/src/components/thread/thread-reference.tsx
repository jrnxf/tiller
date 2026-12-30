import {
  threadLinkPrefix as prefix,
  threadLinkIdPattern as idPattern,
  threadReferenceParts as parts,
  type ThreadReference as Reference,
} from "@jrnxf/tiller/chat/protocol"
import { Link } from "@tanstack/react-router"
import { MessageSquareIcon } from "lucide-react"

import { useThreadTitles } from "@/app/thread-list"
import { cn } from "@/lib/utils"

export const chipClass =
  "inline-flex h-5.5 max-w-full items-center gap-1 rounded-md border bg-muted px-1.5 align-middle text-ui leading-5 whitespace-nowrap text-foreground hover:bg-accent"

export function chipTitle(title: string) {
  return (
    Array.from(title.replace(/\s+/gu, " ").trim()).slice(0, 120).join("") ||
    "New thread"
  )
}

export function linkText({ id, title }: Reference) {
  return `[${chipTitle(title).replace(/[\\[\]]/g, "\\$&")}](${prefix}${id})`
}

// Copy link uses the app scheme on desktop and this origin in the browser.
export function pastedText(
  text: string,
  titles: ReadonlyMap<string, string>,
  pageOrigin: string,
) {
  const origin = pageOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const url = new RegExp(
    String.raw`(^|[\s(])(?:${prefix}|${origin}/threads/)(${idPattern})(?![\w/?#-])`,
    "g",
  )
  return text.replace(
    url,
    (whole: string, before: string, id: string, offset: number) => {
      if (before === "(" && text[offset - 1] === "]") return whole
      const title = titles.get(id)
      return title === undefined ? whole : before + linkText({ id, title })
    },
  )
}

export function ThreadMessage({ text }: { text: string }) {
  return parts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <MessageChip key={index} reference={part} />
    ),
  )
}

function MessageChip({ reference }: { reference: Reference }) {
  const titles = useThreadTitles()
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: reference.id }}
      className={cn(chipClass, "bg-background")}
    >
      <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">
        {chipTitle(titles.get(reference.id) ?? reference.title)}
      </span>
    </Link>
  )
}
