// The chat of a parent thread with one child thread (tools for threads spec
// 5.6). At rest it is one row, as in the list of a messages app: who the
// child is and the last message. A click opens the messages in place, the
// child on the left and the parent on the right. All of it is grey: a color
// for each child or state made the cards louder than the answer under them.
import {
  shortAge,
  type ChildChat,
  type ChildChatMessage,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import { childStateWords } from "@shared/thread/turn-words"
import { Link } from "@tanstack/react-router"
import { ArrowUpRightIcon, ChevronDownIcon, GitForkIcon } from "lucide-react"
import * as React from "react"

import { MarkdownText } from "@/components/ai/markdown"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { useClockValue } from "@/lib/clock"
import { plainText } from "@/lib/message-rail"
import { cn } from "@/lib/utils"

/** The messages that an open chat shows before "Show 4 earlier". */
const SHOWN = 6

const speakers = { child: "Child", parent: "Parent" } as const

export function ChildChatCard({
  chat,
  summary,
}: {
  chat: ChildChat
  /** The summary of the child from the thread list, or null. */
  summary: ThreadRow | null
}) {
  const [open, setOpen] = React.useState(false)
  const last = chat.messages.at(-1)
  if (last === undefined) return null
  const title = plainTitle(summary?.title ?? chat.title) ?? "A child thread"
  // Only the newest chat of a child says that it works: an older card holds
  // what was said then.
  const live =
    chat.newest &&
    (summary?.state === "running" || summary?.state === "waiting")
  const failed =
    !live &&
    chat.messages.findLast((message) => message.by === "child")?.end ===
      "failed"
  return (
    <Collapsible
      data-slot="child-chat"
      open={open}
      onOpenChange={setOpen}
      render={
        <div className="@container overflow-hidden rounded-(--r-xl) bg-page inset-ring inset-ring-fg7 dark:bg-popover" />
      }
    >
      <div className="group/row relative flex h-14 items-center gap-2.5 pr-3 pl-2.5 text-muted-foreground transition-colors duration-120 has-[[data-slot=child-chat-toggle]:hover]:bg-fg7">
        <CollapsibleTrigger
          data-slot="child-chat-toggle"
          render={
            <button
              type="button"
              aria-label={`Messages with ${title}`}
              className="absolute inset-0 cursor-pointer rounded-(--r-xl) outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
            />
          }
        />
        <span
          aria-hidden
          className="pointer-events-none relative grid size-8 shrink-0 place-items-center rounded-(--r-lg) bg-fg7 text-soft-foreground transition-transform duration-160 ease-out-strong group-has-[[data-slot=child-chat-toggle]:active]/row:scale-95 motion-reduce:transition-none dark:bg-fg10"
        >
          <GitForkIcon className="size-4" />
          {(live || failed) && (
            <span
              className={cn(
                "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-page dark:ring-popover",
                live
                  ? "bg-foreground"
                  : "border-2 border-foreground bg-page dark:bg-popover",
              )}
            />
          )}
        </span>
        <span className="pointer-events-none min-w-0 flex-1 text-ui leading-4.5">
          <span className="flex items-baseline gap-1.75 whitespace-nowrap">
            <span className="truncate font-medium text-foreground">
              {title}
            </span>
            {live && summary !== null && (
              <span className="sr-only">{childStateWords[summary.state]}</span>
            )}
            <span className="shrink-0 text-xs @max-lg:hidden">
              Child thread
            </span>
          </span>
          <span className="mt-px grid">
            <span
              aria-hidden={open}
              className={cn(
                "col-start-1 row-start-1 truncate transition-opacity duration-150",
                open && "opacity-0",
              )}
            >
              <Preview message={last} live={live} />
            </span>
            <span
              aria-hidden={!open}
              className={cn(
                "col-start-1 row-start-1 truncate transition-opacity duration-150",
                !open && "opacity-0",
              )}
            >
              {chat.messages.length}{" "}
              {chat.messages.length === 1 ? "message" : "messages"}
            </span>
          </span>
        </span>
        <LastAge at={last.at} />
        <Button
          variant="ghost"
          size="icon-xs"
          nativeButton={false}
          aria-label={`Open ${title}`}
          title="Open thread"
          className="relative -mr-1.5 -ml-1"
          render={
            <Link to="/threads/$threadId" params={{ threadId: chat.thread }} />
          }
        >
          <ArrowUpRightIcon className="size-3.5" />
        </Button>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "pointer-events-none size-3.5 shrink-0 transition-transform duration-200 ease-out-strong motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </div>
      <CollapsibleContent
        render={
          <div
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- the scale has no transition of only these two
            className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-220 ease-out-strong data-ending-style:h-0 data-ending-style:opacity-0 data-ending-style:duration-180 data-starting-style:h-0 data-starting-style:opacity-0 motion-reduce:transition-none"
          />
        }
      >
        <Messages messages={chat.messages} />
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The word before a message that ended a turn with no success. */
function endWordOf({ end }: ChildChatMessage): string | null {
  if (end === "failed") return "Failed"
  return end === "stopped" ? "Stopped" : null
}

/**
 * The last message on one line, with no Markdown marks. A child that runs
 * again shows no end word: "Stopped." beside its live dot said both.
 */
function Preview({
  message,
  live,
}: {
  message: ChildChatMessage
  live: boolean
}) {
  const text = React.useMemo(() => plainText(message.text), [message.text])
  const endWord = live ? null : endWordOf(message)
  return (
    <>
      {endWord !== null && (
        <span className="font-medium text-foreground">{endWord}. </span>
      )}
      {message.by === "parent" && "Parent: "}
      {text}
    </>
  )
}

function LastAge({ at }: { at: number | null }) {
  const age = useClockValue((now) => (at === null ? null : shortAge(now - at)))
  return age === null ? null : (
    <time className="pointer-events-none meta-size num @max-lg:hidden">
      {age}
    </time>
  )
}

function Messages({ messages }: { messages: readonly ChildChatMessage[] }) {
  const [all, setAll] = React.useState(false)
  // Only a message that comes while the chat is open moves in.
  const [first] = React.useState(() => new Set(messages.map(({ key }) => key)))
  const shown = all ? messages : messages.slice(-SHOWN)
  const hidden = messages.length - shown.length
  const both = messages.some((message) => message.by === "parent")
  return (
    <div className="flex flex-col px-2.5 pb-3 text-muted-foreground">
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="mt-0.5 self-center"
          onClick={() => setAll(true)}
        >
          Show {hidden} earlier
        </Button>
      )}
      {both && (
        <div
          aria-hidden
          className="flex justify-between px-0.5 pt-1.5 pb-0.5 meta-size leading-4"
        >
          <span>{speakers.child}</span>
          <span>{speakers.parent}</span>
        </div>
      )}
      <div role="list" className="flex flex-col">
        {shown.map((message, index) => (
          <Bubble
            key={message.key}
            message={message}
            starts={shown[index - 1]?.by !== message.by}
            ends={shown[index + 1]?.by !== message.by}
            arrives={!first.has(message.key)}
          />
        ))}
      </div>
    </div>
  )
}

function Bubble({
  message,
  starts,
  ends,
  arrives,
}: {
  message: ChildChatMessage
  /** The first message in a row of one speaker, and the last one. */
  starts: boolean
  ends: boolean
  /** The message came while the chat was open. */
  arrives: boolean
}) {
  const child = message.by === "child"
  const endWord = endWordOf(message)
  return (
    <div
      role="listitem"
      data-slot="child-chat-message"
      data-by={message.by}
      className={cn(
        "max-w-[82%] rounded-(--r-lg) px-2.75 py-1.5 text-ui leading-4.75 wrap-break-word text-foreground first:mt-0",
        starts ? "mt-2" : "mt-0.5",
        child
          ? "self-start bg-background inset-ring inset-ring-fg7 dark:inset-ring-fg10"
          : "self-end bg-fg7 dark:bg-fg10",
        // The corners inside a row of messages, on the side of the speaker.
        !starts && (child ? "rounded-tl-xs" : "rounded-tr-xs"),
        !ends && (child ? "rounded-bl-xs" : "rounded-br-xs"),
        arrives &&
          "origin-bottom-left transition duration-220 ease-out-strong motion-reduce:transition-none starting:translate-y-1.5 starting:scale-97 starting:opacity-0",
      )}
    >
      <span className="sr-only">{speakers[message.by]}: </span>
      {endWord !== null && <span className="font-medium">{endWord}. </span>}
      <MarkdownText
        text={message.text}
        className="[&_figure]:my-2 [&_ol]:my-2 [&_p]:my-2 [&_pre]:my-2 [&_ul]:my-2"
      />
    </div>
  )
}
