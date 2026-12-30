import {
  linkLabel,
  messageParts as parts,
  threadLinkPrefix as prefix,
  threadLinkIdPattern as idPattern,
  type AttachmentRef,
  type ThreadReference as Reference,
} from "@jrnxf/tiller/chat/protocol"
import { Link } from "@tanstack/react-router"
import { MessageSquareIcon } from "lucide-react"

import { FileChip } from "./file-chip"
import { sentViewFile, useFileViewer } from "./file-viewer"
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
  return `[${linkLabel(chipTitle(title))}](${prefix}${id})`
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

/** The text of a message, with its threads and its files as chips. */
export function ThreadMessage({
  text,
  files = [],
}: {
  text: string
  /** The files of the message, which its text can name. */
  files?: readonly AttachmentRef[]
}) {
  const view = useFileViewer()
  return parts(text).map((part, index) => {
    if (typeof part === "string") return part
    if (!("file" in part)) return <MessageChip key={index} reference={part} />
    const file = files.find((f) => f.id === part.file)
    if (file === undefined) return part.name
    return (
      <FileChip
        key={index}
        file={{ ...file, name: part.name }}
        {...(view === null
          ? {}
          : {
              onClick: () => view(files.map(sentViewFile), files.indexOf(file)),
            })}
      />
    )
  })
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
