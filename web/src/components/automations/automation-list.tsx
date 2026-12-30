// The list of the Automations page (automations spec 5.15): one row for each
// automation, with its state on the right and its menu. The order and the
// words come from `web/src/api/automation-rows.ts`.
import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import {
  BellIcon,
  EllipsisIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { KindTile } from "./kind-tile"
import { LABEL, LIST, ROW } from "./page-layout"
import { triggerIcon } from "./trigger-icon"
import {
  useHeldAutomations,
  useWaitingChanges,
  WaitingAutomations,
  WaitingChanges,
} from "./waiting-changes"
import {
  activeCount,
  automationRows,
  runLabel,
  runOff,
  type AutomationRow,
} from "@/api/automation-rows"
import { timesOf } from "@/api/automation-view"
import {
  awayWords,
  isSilent,
  type JoinedAutomations,
  type MachineAutomations,
} from "@/api/automations"
import { useThreadTitles } from "@/app/thread-list"
import { RepoMark } from "@/components/repo-mark"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useNearClock } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { PageActs } from "./use-page-acts"

/** "5 of 20 active". With no limit that fits the list, "5 active". */
export const countWords = (
  automations: readonly Automation[],
  limit: number | null,
): string =>
  limit === null
    ? `${activeCount(automations)} active`
    : `${activeCount(automations)} of ${limit} active`

export function AutomationList({
  heading,
  joined: { parts, automations },
  limit,
  fresh,
  acts,
}: {
  /** It takes the focus after a delete. */
  heading: React.Ref<HTMLHeadingElement>
  joined: JoinedAutomations
  /** The most active automations, or null for none that fits the list. */
  limit: number | null
  /** The automations that the owner made on this visit. */
  fresh: ReadonlySet<string>
  acts: PageActs
}) {
  const now = useNearClock(automations.flatMap(timesOf))
  const homes = React.useMemo(
    () =>
      new Map(
        parts.flatMap((part) =>
          (part.automations ?? []).map(({ id }) => [id, part] as const),
        ),
      ),
    [parts],
  )
  const away = parts.filter(isSilent)
  const keepers = parts.filter(({ machine }) => machine.keeps)
  const held = useHeldAutomations()
  const newWaits = useWaitingChanges().some(
    ({ change }) => change.automation === null,
  )
  const rows = React.useMemo(
    () => automationRows(automations, now),
    [automations, now],
  )
  return (
    <section data-panel="automation-list" className="mt-7">
      <div className={LABEL}>
        <h2 ref={heading} tabIndex={-1} className="outline-none">
          Your automations
        </h2>
        <span className="font-normal num">
          {countWords(automations, limit)}
        </span>
        {rows.length > 0 && limit !== null && (
          <span className="font-normal @max-xl/automations:hidden">
            · reminders have no cap
          </span>
        )}
      </div>
      {away.length > 0 && (
        <div className="mt-1 text-xs leading-4.5 text-attn">
          {away.map((part) => {
            const { news, rest } = awayWords(part, now)
            return (
              <p key={part.machine.key}>
                <span role="status">{news}</span> {rest}
              </p>
            )
          })}
        </div>
      )}
      {keepers.map(({ machine, away }) => (
        <WaitingAutomations
          key={machine.key}
          machine={machine}
          away={away}
          className={LIST}
        />
      ))}
      {rows.length === 0 ? (
        newWaits ? null : (
          <p className="mt-1.5 rounded-xl border border-dashed border-border-strong px-4 py-3.5 text-ui leading-5 text-pretty text-muted-foreground">
            Nothing yet. You can also say it in any thread:{" "}
            <code className="rounded-sm bg-muted box-decoration-clone px-1 py-0.5 font-mono text-xs text-foreground">
              remind me to check the deploy every weekday at 9
            </code>
          </p>
        )
      ) : (
        <ul className={LIST}>
          {rows.map((row) => (
            <Row
              key={row.automation.id}
              row={row}
              isNew={fresh.has(row.automation.id)}
              acts={acts}
              held={held.has(row.automation.id)}
              home={homes.get(row.automation.id)}
              named={parts.length > 1}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

const Dot = () => (
  <span aria-hidden className="mx-1.5 shrink-0">
    ·
  </span>
)

function Row({
  row: { automation, state, when, ask, failedAge },
  isNew,
  acts,
  held,
  home,
  named,
}: {
  row: AutomationRow
  isNew: boolean
  acts: PageActs
  /** A change of it waits for the machine. */
  held: boolean
  /** The machine that keeps it. */
  home: MachineAutomations | undefined
  /** The list has two machines or more, so the row names its own. */
  named: boolean
}) {
  const away = home?.away ?? true
  // No second change goes over one that waits.
  const noChange = (away && home?.machine.keeps !== true) || held
  const { id, name, place, thread } = automation
  const reminder = automation.kind === "reminder"
  const quiet = state.kind === "paused" || state.kind === "ended"
  const label = repositoryLabel(place ?? undefined)
  const titles = useThreadTitles()
  const title = reminder && thread !== null ? titles.get(thread) : undefined
  const error = acts.errors.get(id)
  const menu = React.useRef<HTMLButtonElement>(null)
  return (
    <li
      data-row={id}
      data-state={state.kind}
      className={cn(
        ROW,
        reminder && "py-1.75 @xl/automations:py-1.5",
        "hover:bg-muted/40 @xl/automations:first:rounded-t-xl @xl/automations:last:rounded-b-xl",
      )}
    >
      <KindTile
        icon={reminder ? BellIcon : triggerIcon(automation)}
        look={reminder ? "bare" : "tile"}
        className={cn(quiet && "opacity-55")}
      />
      <div className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/automations/$id"
            params={{ id }}
            // The whole row is the link. The buttons sit above it.
            className={cn(
              "min-w-0 text-base leading-5.5 outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset @xl/automations:truncate @xl/automations:text-ui @xl/automations:leading-5 @xl/automations:font-medium",
              reminder && "text-soft-foreground @xl/automations:font-normal",
              quiet && "text-muted-foreground @xl/automations:font-normal",
            )}
          >
            {name}
          </Link>
          {isNew && (
            <Badge variant="secondary" size="sm">
              New
            </Badge>
          )}
        </span>
        <span className="line-clamp-2 min-w-0 text-ui leading-4.5 text-muted-foreground @xl/automations:flex @xl/automations:items-center @xl/automations:text-xs @xl/automations:leading-4.5">
          {reminder && (
            <>
              <span className="shrink-0">Reminder</span>
              <Dot />
            </>
          )}
          <span className="num @xl/automations:min-w-0 @xl/automations:truncate">
            {when}
          </span>
          {named && home !== undefined && (
            <>
              <Dot />
              {/* A narrow row is one text: it wraps after the dot. */}{" "}
              <span data-part="machine" className="shrink-0">
                {home.machine.name}
              </span>
            </>
          )}
          {label !== null && !reminder && (
            <span className="contents @max-xl/automations:hidden">
              <Dot />
              <RepoMark
                label={label}
                repository={place?.repository}
                machine={home?.machine.key}
                className="mr-1 size-3.5 shrink-0"
              />
              <span className="min-w-0 truncate">{label}</span>
            </span>
          )}
          {title !== undefined && (
            <span className="contents @max-xl/automations:hidden">
              <Dot />
              <MessageSquareIcon aria-hidden className="mr-1 size-3 shrink-0" />
              <span className="min-w-0 truncate">{title}</span>
            </span>
          )}
          {ask !== null && (
            <span className="contents @max-xl/automations:hidden">
              <Dot />
              <span className="min-w-0 truncate">{ask}</span>
            </span>
          )}
          {failedAge !== null && (
            <span className="contents @max-xl/automations:hidden">
              <Dot />
              <span className="shrink-0 text-destructive">
                Last run failed {failedAge} ago
              </span>
            </span>
          )}
        </span>
        {error !== undefined && (
          <span
            role="alert"
            className="text-xs leading-4.5 text-pretty text-destructive"
          >
            {error}
          </span>
        )}
        {home?.machine.keeps === true && (
          <WaitingChanges automation={id} machine={home.machine} away={away} />
        )}
      </div>
      <div className="flex flex-col items-end text-ui leading-5 whitespace-nowrap num @xl/automations:flex-row @xl/automations:text-xs">
        {failedAge !== null && (
          <span className="text-destructive @xl/automations:hidden">
            Failed
          </span>
        )}
        <StateWords state={state} />
      </div>
      <div className="relative @max-xl/automations:hidden">
        {state.kind === "waits" && state.thread !== null && (
          <Button
            size="sm"
            variant="outline"
            data-command="answer-automation"
            nativeButton={false}
            render={
              <Link
                to="/threads/$threadId"
                params={{ threadId: state.thread }}
                aria-label={`Open the thread of ${name}`}
              />
            }
          >
            Open
          </Button>
        )}
        {state.kind === "paused" && (
          <Button
            size="sm"
            variant="outline"
            data-command="resume-automation"
            aria-label={`Resume ${name}`}
            disabled={noChange || acts.busy.has(id)}
            focusableWhenDisabled
            onClick={() => {
              // The button leaves with the answer. The menu stays.
              menu.current?.focus({ preventScroll: true })
              acts.act(automation, "resume")
            }}
          >
            <PlayIcon aria-hidden />
            Resume
          </Button>
        )}
      </div>
      <RowMenu
        ref={menu}
        automation={automation}
        waits={state.kind === "waits" ? state.thread : null}
        acts={acts}
        away={away}
        noChange={noChange}
      />
    </li>
  )
}

function StateWords({ state }: { state: AutomationRow["state"] }) {
  switch (state.kind) {
    case "waits":
      return (
        <>
          <span className="font-semibold text-attn">Waits on you</span>
          <span className="text-muted-foreground @xl/automations:ml-1 @xl/automations:font-semibold @xl/automations:text-attn">
            {state.age}
          </span>
        </>
      )
    case "starting":
      return <span className="text-live">Starting</span>
    case "working":
      return <span className="text-live">Working</span>
    case "next":
      return <span className="text-soft-foreground">{state.text}</span>
    case "event":
      return <span className="text-soft-foreground">On event</span>
    case "paused":
      return <span className="text-muted-foreground">Paused</span>
    case "ended":
      return <span className="text-muted-foreground">Ended</span>
  }
}

function RowMenu({
  ref,
  automation,
  waits,
  acts,
  away,
  noChange,
}: {
  ref: React.Ref<HTMLButtonElement>
  automation: Automation
  /** The thread of the run that waits on the owner. */
  waits: string | null
  acts: PageActs
  /** Its machine does not answer, so no run starts. */
  away: boolean
  noChange: boolean
}) {
  const { id, name, state } = automation
  const off = noChange || acts.busy.has(id)
  const noRun = runOff(automation)
  const item = "max-md:min-h-11 pointer-coarse:min-h-11"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={ref}
            size="icon-sm"
            variant="ghost"
            aria-label={`More for ${name}`}
            data-command="automation-menu"
            className="relative after:absolute after:-inset-2"
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {waits !== null && (
          <>
            <DropdownMenuItem
              className={item}
              data-command="answer-automation"
              render={
                <Link to="/threads/$threadId" params={{ threadId: waits }} />
              }
            >
              <MessageSquareIcon />
              Open the thread
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          className={item}
          data-command="run-automation"
          disabled={
            away || acts.busy.has(id) || acts.starting.has(id) || noRun !== null
          }
          onClick={() => acts.act(automation, "run")}
        >
          <PlayIcon />
          <span className="flex min-w-0 flex-col">
            {runLabel(automation)}
            {noRun !== null && (
              <span className="text-xs leading-4 text-pretty">{noRun}</span>
            )}
          </span>
        </DropdownMenuItem>
        {state === "active" && (
          <DropdownMenuItem
            className={item}
            data-command="pause-automation"
            disabled={off}
            onClick={() => acts.act(automation, "pause")}
          >
            <PauseIcon />
            Pause
          </DropdownMenuItem>
        )}
        {state === "paused" && (
          <DropdownMenuItem
            className={item}
            data-command="resume-automation"
            disabled={off}
            onClick={() => acts.act(automation, "resume")}
          >
            <PlayIcon />
            Resume
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          className={item}
          data-command="edit-automation"
          render={<Link to="/automations/$id/edit" params={{ id }} />}
        >
          <PencilIcon />
          Edit
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={item}
          variant="destructive"
          data-command="delete-automation"
          disabled={off}
          onClick={() => acts.act(automation, "delete")}
        >
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
