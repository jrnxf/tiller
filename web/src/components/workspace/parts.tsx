// The parts that the Workspace screens and the section sidebar share
// (desktop shell spec 5.12 and 5.13): the quota and the column of a screen.
import * as React from "react"

import { usePlanUsageRead } from "@/api/limits"
import { quotaOfLimits, type Quota } from "@/api/limits-view"
import { PaneFrameContext } from "@/components/page"
import { useSettings } from "@/components/settings/use-settings"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

/**
 * The quota of the plan week (spec 5.12): the weekly window of `provider`, or
 * the one with the highest use, from the machines of the page (more drivers
 * spec 5.8). Null with no current reading.
 */
export function useQuota(provider?: string): Quota | null {
  const { limits } = usePlanUsageRead()
  const now = useMinute()
  return limits === undefined ? null : quotaOfLimits(limits, now, provider)
}

/** Hides a part in a sidebar foot with no room for it. */
const wideFoot = "@max-[18rem]/sidebar-foot:hidden"

/**
 * A part of the quota text with a dot after it. The text cuts the dot of the
 * last part of each line, so a dot shows only between two parts.
 */
const dotted =
  "whitespace-nowrap after:inline-block after:w-2 after:text-center after:content-['·']"

/**
 * The bar and "41% used" of the quota, beside Settings in the sidebar foot and
 * in the phone bottom bar. The foot has no room for the provider and the week,
 * so they are in the title. A number that is not live shows its age in place of
 * the bar: "41% used · 3h ago". A narrow foot has no bar, and an old number has
 * no "used": "41% · 3h ago". An age that does not fit goes on a second line in
 * the height of the row, so no icon moves.
 */
export function QuotaMeta({ quota }: { quota: Quota }) {
  return (
    <span
      data-slot="workspace-quota"
      title={quota.title}
      className="flex min-w-0 items-center gap-1.5 meta-size leading-3.5 text-muted-foreground num"
    >
      {quota.age === null && (
        <span
          aria-hidden
          className={cn(
            "relative h-1 w-8 shrink-0 overflow-hidden rounded-full bg-fg7",
            wideFoot,
          )}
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
      {quota.age === null ? (
        <span className="whitespace-nowrap">{quota.percent}% used</span>
      ) : (
        <span className="min-w-0 overflow-hidden">
          <span className="-mr-2 flex flex-wrap justify-end">
            <span className={dotted}>
              {quota.percent}%<span className={wideFoot}> used</span>
            </span>
            <span className={dotted}>{quota.age}</span>
          </span>
        </span>
      )}
    </span>
  )
}

/**
 * The quota beside Settings in the sidebar foot: a click opens Usage in the
 * settings dialog (settings dialog spec 5.2). Nothing with no sample.
 * `provider` is the agent of the open thread. `onOpen` runs first: the sheet
 * closes.
 */
export function QuotaButton({
  provider,
  onOpen,
}: {
  provider: string | undefined
  onOpen?: () => void
}) {
  const settings = useSettings()
  const quota = useQuota(provider)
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
      className="flex h-8 min-w-0 items-center rounded-md px-2 outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 @max-[18rem]/sidebar-foot:px-1"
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
