// The parts that the Workspace screens and the section sidebar share
// (desktop shell spec 5.12 and 5.13): the gate of the host API, the quota
// and the column of a screen.
import * as React from "react"

import { usePlanUsageRead } from "@/api/limits"
import { quotaOfLimits, type Quota } from "@/api/limits-view"
import { useHubRefusedDevice } from "@/app/thread-list"
import { PageHeader, PaneFrameContext } from "@/components/page"
import { useSettings } from "@/components/settings/use-settings"
import { useMinute } from "@/hooks/use-minute"
import { readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"

/**
 * A route loader that reads the host API. In the shell it reads nothing, and
 * the screen shows `PairHub`.
 */
export function hostLoader<Args extends unknown[], Result>(
  load: (...args: Args) => Result,
): (...args: Args) => Result | undefined {
  return (...args) => (readsHost ? load(...args) : undefined)
}

/** The words of a screen whose hub refused this device (sign-in spec 5.11). */
export const HUB_REMOVED_LINE =
  "This device was removed from the hub. Pair again."

/**
 * The line of a host screen in the shell, in place of its data: no hub yet,
 * or a hub that refused this device. The runner threads stay either way.
 */
export function PairHubLine({ className }: { className?: string }) {
  const removed = useHubRefusedDevice()
  return (
    <p
      data-slot="pair-hub"
      data-state={removed ? "removed" : "none"}
      role={removed ? "alert" : undefined}
      className={cn("text-ui leading-5 text-muted-foreground", className)}
    >
      {removed ? HUB_REMOVED_LINE : "Pair a hub to see this."}
    </p>
  )
}

/** A whole screen that reads the host API, in the shell. */
export function PairHub({ title }: { title: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={title} />
      <PairHubLine className="px-6 py-5" />
    </div>
  )
}

/**
 * The host screen in the browser build, or `PairHub` in the shell. The
 * screen and its loader read nothing in the shell.
 */
export function hostScreen<Props extends object>(
  title: string,
  Screen: (props: Props) => React.ReactNode,
): (props: Props) => React.ReactNode {
  function HostScreen(props: Props) {
    if (!readsHost) return <PairHub title={title} />
    return <Screen {...props} />
  }
  HostScreen.displayName = `HostScreen(${title})`
  return HostScreen
}

/**
 * The quota of the plan week (spec 5.12): the weekly window with the highest
 * use, from the runner of this Mac or from the Macs of the hub (more drivers
 * spec 5.8). Null with no current reading.
 */
export function useQuota(): Quota | null {
  const { limits } = usePlanUsageRead()
  const now = useMinute()
  return limits === undefined ? null : quotaOfLimits(limits, now)
}

/**
 * The bar and "41%" of the quota, beside Settings in the sidebar foot and in
 * the phone bottom bar. The foot has no room for the provider and the week,
 * so they are in the title. A number that is not live shows its age in place
 * of the bar: "41% · 3h ago".
 */
export function QuotaMeta({ quota }: { quota: Quota }) {
  return (
    <span
      data-slot="workspace-quota"
      title={quota.title}
      className="flex shrink-0 items-center gap-1.5 meta-size whitespace-nowrap text-muted-foreground num"
    >
      {quota.age === null && (
        <span
          aria-hidden
          className="relative h-1 w-8 overflow-hidden rounded-full bg-fg7"
        >
          <span
            className={cn(
              "absolute inset-y-0 left-0 w-(--quota) rounded-full",
              quota.atCeiling ? "bg-attn" : "bg-muted-foreground",
            )}
            style={
              {
                "--quota": `${Math.min(100, quota.percent)}%`,
              } as React.CSSProperties
            }
          />
        </span>
      )}
      {quota.percent}%{quota.age !== null && ` · ${quota.age}`}
    </span>
  )
}

/**
 * The quota beside Settings in the sidebar foot: a click opens Usage in the
 * settings dialog (settings dialog spec 5.2). Nothing with no sample.
 * `onOpen` runs first: the sheet closes.
 */
export function QuotaButton({ onOpen }: { onOpen?: () => void }) {
  const settings = useSettings()
  const quota = useQuota()
  if (quota === null) return null
  return (
    <button
      type="button"
      data-slot="quota-button"
      aria-label={`Usage: ${quota.label}`}
      onClick={() => {
        onOpen?.()
        settings.open("usage")
      }}
      className="flex h-8 shrink-0 items-center rounded-md px-2 outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <QuotaMeta quota={quota} />
    </button>
  )
}

/**
 * The column of a Workspace screen: centred, as wide as the owner's mocks
 * (780px), under a header that spans the main area.
 */
export function WorkspaceColumn({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const frame = React.useContext(PaneFrameContext)
  if (frame !== null) {
    return <frame.Column className={className}>{children}</frame.Column>
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          "mx-auto w-full max-w-[51.5rem] px-6 pt-5 pb-10",
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * Opens the full list on the group of a repository, with a short flash
 * (spec 5.13, "Open" on a repository row). The shell gives it.
 */
export const OpenGroupContext = React.createContext<(key: string) => void>(
  () => undefined,
)

/** How long the flash of an opened group lasts. index.css has its keyframes. */
export const GROUP_FLASH_MS = 1200

/**
 * The thread lists in the page that can show a group: the list in the
 * sidebar and the list in the sheet. Each one answers for itself, because
 * its rows out of view are not in the page.
 */
const groupFlashers = new Set<(key: string) => boolean>()

/**
 * Lets a thread list answer `flashGroup`. `flash` scrolls the group into
 * view and flashes it, and returns false when the list does not show.
 */
export function useGroupFlasher(flash: (key: string) => boolean) {
  React.useEffect(() => {
    groupFlashers.add(flash)
    return () => {
      groupFlashers.delete(flash)
    }
  }, [flash])
}

/**
 * Scrolls a group of the visible thread list into view and flashes it. The
 * list in the sidebar and the list in the sheet both hold the group, so the
 * one that shows wins.
 */
export function flashGroup(key: string): boolean {
  for (const flash of groupFlashers) if (flash(key)) return true
  return false
}
