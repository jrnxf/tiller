// The drafts in the thread list (draft threads spec 6): the new threads that
// the owner left before the send. The group sits over the threads, in the
// sidebar and in the phone list. Its rows have the layout of a thread row.
import {
  providerLabelOf,
  restAge,
  shortNameIn,
  type ThreadGroup,
  type UnsentThread,
} from "@jrnxf/tiller/chat/client"
import { plainLinks, plainTitle } from "@jrnxf/tiller/chat/protocol"
import { Link, useNavigate, useRouterState } from "@tanstack/react-router"
import { SquarePenIcon, XIcon } from "lucide-react"
import * as React from "react"

import { HOME, isOther, useOtherMachines } from "@/api/other-machines"
import { unsentStore, useUnsentThreads } from "@/api/unsent-threads"
import { usePlaceName, useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { newThreadPage, newThreadTo } from "@/components/nav"
import { PlaceLabel } from "@/components/place-chip"
import { PlaceMark } from "@/components/repo-mark"
import { ProjectName } from "@/components/row-fields"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { toast } from "@/components/ui/toast"
import { isPhoneNow } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

/** The id of the draft that the page shows, or null. */
function useOpenDraft(): string | null {
  return useRouterState({
    select: ({ location }) => {
      const { pathname } = location
      if (pathname !== newThreadPage.to && pathname !== newThreadPage.phoneTo) {
        return null
      }
      const search: Record<string, unknown> = location.search
      return typeof search.draft === "string" ? search.draft : null
    },
  })
}

/** The first line that has words, else the files (spec 6.3). */
function titleOf({ text, files }: UnsentThread): string {
  // A pasted text can be long, and the row shows only its start.
  const line = plainLinks(text.trimStart().split("\n", 1)[0] ?? "")
    .trim()
    .slice(0, 300)
  const title = plainTitle(line)
  if (title !== null) return title
  const [file] = files
  return files.length === 1 && file !== undefined
    ? file.name
    : `${files.length} files`
}

/** Takes the draft out of the list, with a toast that gives it back. */
function useDiscard() {
  const navigate = useNavigate()
  return (draft: UnsentThread, open: boolean) => {
    const undo = unsentStore.discard(draft.id)
    if (open) {
      void navigate({
        to: newThreadTo(isPhoneNow()),
        replace: true,
        state: { startFocus: true },
      })
    }
    const id = toast.add({
      title: "Draft discarded",
      description: titleOf(draft),
      timeout: 5_000,
      data: { undo: true },
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(id)
          undo()
          if (!open) return
          void navigate({
            to: newThreadTo(isPhoneNow()),
            search: { draft: draft.id },
          })
        },
      },
    })
  }
}

type GroupProps = {
  phone?: boolean
  onNavigate?: (() => void) | undefined
}

/** The group over the threads. With no draft, nothing. */
export function UnsentRows(props: GroupProps) {
  const drafts = useUnsentThreads()
  return drafts.length === 0 ? null : <Group {...props} drafts={drafts} />
}

function Group({
  drafts,
  phone = false,
  onNavigate,
}: GroupProps & { drafts: readonly UnsentThread[] }) {
  const { groups } = useThreadListSnapshot()
  const others = useOtherMachines()
  const openId = useOpenDraft()
  const discard = useDiscard()
  return (
    <section
      data-panel="drafts"
      aria-label="Drafts"
      className={cn(
        "flex shrink-0 flex-col",
        // The line is between the drafts and what follows them.
        phone
          ? "divide-y border-b last:border-b-0"
          : "gap-px after:mx-2.5 after:mt-2 after:border-b after:border-border group-last/above:after:hidden",
      )}
    >
      {drafts.map((draft) => {
        const open = !phone && draft.id === openId
        return (
          <Row
            key={draft.id}
            draft={draft}
            groups={groups}
            // The page opens the draft of a machine that is gone at home.
            machine={
              others.some(({ key }) => key === draft.machine)
                ? draft.machine
                : HOME
            }
            open={open}
            phone={phone}
            onNavigate={onNavigate}
            onDiscard={() => discard(draft, open)}
          />
        )
      })}
    </section>
  )
}

function Row({
  draft,
  groups,
  machine,
  open,
  phone,
  onNavigate,
  onDiscard,
}: {
  draft: UnsentThread
  groups: readonly ThreadGroup[]
  /** The key of its machine. */
  machine: string
  /** The page shows this draft. */
  open: boolean
  phone: boolean
  onNavigate: (() => void) | undefined
  onDiscard: () => void
}) {
  const titleId = React.useId()
  const row = React.useRef<HTMLDivElement>(null)
  const age = useClockValue((now) => restAge(now - draft.createdAt))
  const { folder, provider } = draft
  const place = {
    folder: folder?.folder || undefined,
    repository: folder?.repository,
  }
  const label = usePlaceName()(place) ?? "No project"
  /** The keys go on from the row that takes its place. */
  const nextLink = () => {
    const node = row.current
    const next = node?.nextElementSibling ?? node?.previousElementSibling
    return next?.querySelector("a") ?? null
  }
  const discard = () => {
    if (!open && row.current?.contains(document.activeElement)) {
      nextLink()?.focus({ preventScroll: true })
    }
    onDiscard()
  }
  const discardFromMenu = () => {
    const next = open ? null : nextLink()
    onDiscard()
    // The menu gives the focus back to its row, which is gone by then.
    requestAnimationFrame(() => next?.focus({ preventScroll: true }))
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        ref={row}
        data-slot="unsent-row"
        data-draft={draft.id}
        className="group/draft relative shrink-0 select-none [-webkit-touch-callout:none]"
      >
        <Link
          to={newThreadTo(phone)}
          search={{ draft: draft.id }}
          onClick={onNavigate}
          draggable={false}
          data-selected={open || undefined}
          aria-current={open ? "page" : undefined}
          className={cn(
            "flex min-w-0 flex-col text-xs text-muted-foreground outline-none",
            phone
              ? "gap-0.5 py-2.5 pr-11 focus-visible:bg-muted active:bg-muted"
              : "rounded-md px-2.5 py-1.75 group-hover/draft:not-data-selected:bg-sidebar-accent/60 group-data-popup-open/draft:not-data-selected:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 data-selected:bg-sidebar-accent",
          )}
        >
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              phone ? "h-4.5" : "mb-0.5 h-5",
            )}
          >
            <SquarePenIcon
              role="img"
              aria-label="Draft"
              className="size-3.5 shrink-0 text-attn"
            />
            <span title={label} className="flex min-w-0 items-center gap-1">
              <PlaceMark
                place={place}
                machine={machine}
                className={phone ? "size-3.5" : undefined}
              />
              <ProjectName name={phone ? label : shortNameIn(groups, label)} />
            </span>
            <span
              className={cn(
                "ml-auto min-w-5.75 shrink-0 pl-1 text-right num",
                // Its room stays, so nothing moves for the X.
                !phone &&
                  (open
                    ? "invisible"
                    : "group-hover/draft:invisible group-has-focus-visible/draft:invisible group-data-popup-open/draft:invisible pointer-coarse:invisible"),
              )}
            >
              {age}
            </span>
          </span>
          <span
            id={titleId}
            dir="auto"
            className={cn(
              "truncate",
              phone
                ? "text-base/5.5 text-foreground"
                : cn(
                    "text-sm",
                    open
                      ? "font-medium text-sidebar-title-open"
                      : "text-sidebar-title",
                  ),
            )}
          >
            {titleOf(draft)}
          </span>
          <span
            className={cn(
              "flex h-4 min-w-0 items-center gap-2.25",
              !phone && "mt-0.5",
            )}
          >
            <PlaceLabel
              thread={{
                source: machine,
                place: isOther(machine) ? "remote" : "mac",
              }}
              className="max-w-full shrink gap-1 [&>svg]:size-3.25"
            />
            {provider !== null && (
              <AgentMark
                provider={provider}
                title={providerLabelOf(provider)}
                className="ml-auto size-3.25 shrink-0"
              />
            )}
          </span>
        </Link>
        {/* Beside the link, not in it: a button cannot live inside a link. */}
        <button
          type="button"
          data-command="discard-draft"
          aria-label="Discard draft"
          aria-describedby={titleId}
          title="Discard draft"
          onClick={discard}
          className={cn(
            "absolute flex items-center justify-center text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            phone
              ? "top-1/2 -right-3 size-11 -translate-y-1/2 rounded-full active:bg-muted"
              : [
                  "top-1.25 right-1 size-6 rounded-md hover:bg-fg10 hover:text-foreground",
                  !open &&
                    "opacity-0 group-hover/draft:opacity-100 group-has-focus-visible/draft:opacity-100 group-data-popup-open/draft:opacity-100 pointer-coarse:opacity-100",
                ],
          )}
        >
          <XIcon aria-hidden className={phone ? "size-4" : "size-3.5"} />
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-40">
        <DropdownMenuItem
          data-command="discard-draft"
          onClick={discardFromMenu}
        >
          <XIcon aria-hidden />
          Discard draft
        </DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
