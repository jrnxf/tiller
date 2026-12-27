// The state of the hub source in a thread of the hub (hub copy issue 15):
// the line above the composer when the Mac of the thread is off, or when
// the hub refused this device, and the notice in place of a thread that
// the hub does not serve. The copy never leads the log, so a Mac that is
// off means that the view stops at the last entry that the hub holds. A
// message goes to the mailbox of the hub and waits for the Mac (spec 5.8).
import { shortAge, type SourceState } from "@jrnxf/tiller/chat/client"
import { WifiOffIcon } from "lucide-react"
import * as React from "react"

import { ownerOfState, waitsForItsMac } from "@/api/hub-owner"
import { useThreadListSnapshot } from "@/app/thread-list"
import { useThreadView } from "@/components/thread/thread-view"

/** The hub source of the thread list, or undefined. */
function useHubSource(): SourceState | undefined {
  return useThreadListSnapshot().sources.find(
    (source) => source.config.kind === "hub",
  )
}

/** Why the hub refused this device, in the words of the list. */
function refusalText(source: SourceState): string {
  return source.signinRequired
    ? "This device was removed from the hub. Pair again."
    : (source.problem ?? "The hub refused this device.")
}

/** The time now, again each 30s, for the age of the last word of the Mac. */
function useMinuteNow(on: boolean): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

/**
 * The line of a thread of the hub, above the composer: the Mac is off, or
 * the hub refused this device. Nothing while the Mac is on. A stream that
 * drops shows "Reconnecting" in the top bar, not here.
 */
export function HubLine({ threadId }: { threadId: string }) {
  const { log } = useThreadView()
  const snapshot = useThreadListSnapshot()
  const source = useHubSource()
  const summaryOwner = [...snapshot.all, ...snapshot.archived].find(
    (thread) => thread.sourceKind === "hub" && thread.summary.id === threadId,
  )?.summary.owner
  const owner = ownerOfState(log.state) ?? summaryOwner ?? null
  const refused = source?.connection === "refused"
  const off = owner !== null && !owner.open
  const now = useMinuteNow(off)
  if (!refused && !off) return null
  const name = owner?.name ?? "The Mac"
  const heard =
    owner?.heardAt === null || owner?.heardAt === undefined
      ? null
      : shortAge(now - owner.heardAt)
  return (
    <div
      data-slot="hub-line"
      data-state={refused ? "refused" : "off"}
      // Above the queue of the composer, as the plan line sits.
      className="relative shrink-0 -translate-y-[var(--conversation-overlay,0px)] px-4 md:px-5"
    >
      <p
        role="status"
        className="mx-auto flex w-full max-w-(--chat-width) items-start gap-2 pb-2 text-ui leading-5 text-muted-foreground"
      >
        <WifiOffIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {refused && source !== undefined ? (
          <span>{refusalText(source)}</span>
        ) : (
          <span>
            <span className="font-medium text-foreground">{name} is off.</span>{" "}
            {waitsForItsMac(log.state) ? (
              // The Mac did not make this thread yet, so the hub has no copy.
              "The message waits until it is back."
            ) : (
              <>
                This is its copy on the hub
                {heard === null ? "" : `, last heard ${heard} ago`}. A message
                waits until it is back.
              </>
            )}
          </span>
        )}
      </p>
    </div>
  )
}

/**
 * Whether a thread of the hub that has nothing to show yet shows the state
 * of the hub, in place of a skeleton that never ends.
 */
export function blocksHubThread(source: SourceState | undefined): boolean {
  return source?.connection === "refused" || source?.connection === "retrying"
}

/** The state of the hub, in place of a thread of the hub that cannot load. */
export function HubDownNotice() {
  const source = useHubSource()
  if (source === undefined || !blocksHubThread(source)) return null
  const refused = source.connection === "refused"
  return (
    <div
      data-slot="hub-down"
      data-state={source.connection}
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <p className="text-sm text-foreground">
        {refused ? refusalText(source) : "The hub does not answer."}
      </p>
      {!refused && (
        <p className="max-w-80 text-xs text-muted-foreground">
          The thread shows when the hub answers.
        </p>
      )}
    </div>
  )
}
