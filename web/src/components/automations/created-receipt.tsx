// The receipt under the sentence field (automations spec 5.15): what the
// preview turns into after the create. The parts are those of the receipt of
// a thread. The state is live, so a pause from the list shows here too.
import { type AutomationReceipt } from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import {
  BellIcon,
  CheckIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { ChecksRow } from "./github-state"
import {
  Acts,
  FACTS,
  FOOT,
  NOTE,
  ReceiptButton,
  ReceiptFrame,
  ReceiptHead,
  ReceiptRow,
} from "./receipt-parts"
import { triggerIcon } from "./trigger-icon"
import { runLabel, runOff } from "@/api/automation-rows"
import {
  factsOf,
  hasTimes,
  isEvent,
  nextTimes,
  whenValue,
  whenWords,
  zoneOf,
} from "@/api/receipt-view"
import { usePlaceName } from "@/app/thread-list"
import { Button } from "@/components/ui/button"
import { useNearClock } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { PageAct, PageActs } from "./use-page-acts"

/** The entry that a thread would hold for this create. */
const entryOf = (automation: Automation): AutomationReceipt => ({
  seq: 0,
  at: automation.createdAt,
  automation: automation.id,
  act: "made",
  after: automation,
  before: null,
  toolUseId: null,
})

export function CreatedReceipt({
  automation,
  machine,
  acts,
  away,
  onDismiss,
}: {
  automation: Automation
  /** The name of the machine that keeps it and runs it. */
  machine: string
  acts: PageActs
  away: boolean
  onDismiss: () => void
}) {
  const placeName = usePlaceName()
  const { id, name, state, place } = automation
  const now = useNearClock(automation.next)
  const reminder = automation.kind === "reminder"
  const paused = state === "paused"
  const next = nextTimes(automation.next, zoneOf(automation), now)
  // The first run makes the thread. This page is in no thread, so the words
  // stay "One thread" and do not turn into "Another thread".
  const made = { ...automation, thread: null }
  const facts = factsOf(entryOf(made), made, {
    thread: undefined,
    runner: () => machine,
    place: placeName,
  })
  const error = acts.errors.get(id)
  // Pause leaves with its answer, and Resume comes at another place. The focus
  // goes from one to the other.
  const toggle = React.useRef<HTMLButtonElement>(null)
  const pressed = React.useRef(false)
  React.useLayoutEffect(() => {
    const lost = document.activeElement === document.body
    if (pressed.current && lost && state !== "ended") {
      toggle.current?.focus({ preventScroll: true })
    }
    pressed.current = false
  }, [state])
  const off = runOff(automation)
  const note =
    error ??
    (away
      ? `${machine} does not answer, so these buttons do not work.`
      : off !== null
        ? off
        : paused
          ? "No run starts while it is paused."
          : reminder
            ? "An alert. No model runs."
            : "You get an alert when a run waits on you.")
  const press = (what: PageAct) => ({
    disabled:
      away ||
      acts.busy.has(id) ||
      (what === "run" && (off !== null || acts.starting.has(id))),
    focusableWhenDisabled: true,
    onClick: () => {
      pressed.current = what === "pause" || what === "resume"
      acts.act(automation, what)
    },
  })
  return (
    // The page says "Created" in a live element of its own: the count in here
    // moves each second, and a live card would be read again each time.
    <div
      data-panel="created-automation"
      className="@container/receipt animate-in duration-200 ease-out-strong fade-in-0"
    >
      <ReceiptFrame loading={false}>
        <ReceiptHead
          icon={
            paused ? PauseIcon : reminder ? BellIcon : triggerIcon(automation)
          }
          name={name}
          kind={automation.kind}
          repository={place?.repository}
          label={reminder ? null : placeName(place)}
          state={
            paused ? (
              "Paused"
            ) : state === "ended" ? (
              "Ended"
            ) : (
              <>
                <CheckIcon
                  aria-hidden
                  className="mr-1 inline size-3.5 align-text-bottom"
                />
                Created
              </>
            )
          }
          muted={paused}
          action={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Dismiss"
              data-command="dismiss-receipt"
              className="relative -mr-1 after:absolute after:-inset-2.5"
              onClick={onDismiss}
            >
              <XIcon />
            </Button>
          }
        />
        <dl className={FACTS}>
          <ReceiptRow label="When" part="when">
            {whenValue(whenWords(automation))}
          </ReceiptRow>
          {isEvent(automation) && (
            <ChecksRow shown={automation} runner={machine} />
          )}
          {hasTimes(automation) && (
            <ReceiptRow label="Next" part="next">
              {next === null ? (
                paused ? (
                  "None while paused"
                ) : state === "ended" ? (
                  "None. It was set for one time."
                ) : (
                  "Now"
                )
              ) : (
                <>
                  <time
                    className="mr-0.5 font-medium"
                    dateTime={new Date(next.at).toISOString()}
                  >
                    {next.time}, {next.zone}
                  </time>{" "}
                  <span className="whitespace-nowrap text-muted-foreground">
                    {next.until}
                  </span>
                  {next.later !== null && (
                    <span className="mt-0.5 block text-xs text-muted-foreground num">
                      {next.later}
                    </span>
                  )}
                </>
              )}
            </ReceiptRow>
          )}
          {facts.map(({ key, label, value }) => (
            <ReceiptRow key={key} label={label} part={key}>
              {value}
            </ReceiptRow>
          ))}
        </dl>
        <div className={FOOT}>
          <p
            role={error === undefined ? undefined : "alert"}
            className={cn(
              NOTE,
              // A phone has no room for a hint, and a problem must show.
              error === undefined && !away && off === null
                ? "@max-md/receipt:hidden"
                : "@max-md/receipt:basis-full @max-md/receipt:px-1.5 @max-md/receipt:pt-1",
              error !== undefined && "text-destructive",
            )}
          >
            {note}
          </p>
          <Acts busy={acts.busy.has(id)}>
            <ReceiptButton
              variant="outline"
              data-command="delete-automation"
              {...press("delete")}
            >
              <Trash2Icon aria-hidden className="@max-md/receipt:hidden" />
              Delete
            </ReceiptButton>
            {state === "active" && (
              <ReceiptButton
                variant="outline"
                ref={toggle}
                data-command="pause-automation"
                {...press("pause")}
              >
                <PauseIcon aria-hidden className="@max-md/receipt:hidden" />
                Pause
              </ReceiptButton>
            )}
            <ReceiptButton
              variant="outline"
              data-command="edit-automation"
              nativeButton={false}
              render={<Link to="/automations/$id/edit" params={{ id }} />}
            >
              <PencilIcon aria-hidden className="@max-md/receipt:hidden" />
              Edit
            </ReceiptButton>
            <ReceiptButton
              variant="outline"
              data-command="run-automation"
              {...press("run")}
            >
              <PlayIcon aria-hidden className="@max-md/receipt:hidden" />
              {runLabel(automation)}
            </ReceiptButton>
            {paused && (
              <ReceiptButton
                ref={toggle}
                data-command="resume-automation"
                {...press("resume")}
              >
                <PlayIcon aria-hidden className="@max-md/receipt:hidden" />
                Resume
              </ReceiptButton>
            )}
          </Acts>
        </div>
      </ReceiptFrame>
    </div>
  )
}
