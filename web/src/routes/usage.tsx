// The Usage section of the settings dialog (desktop shell spec 5.13): each
// plan window of each provider, with its use and its reset time (more drivers
// spec 5.8). The shell reads the runner of this Mac. A browser or a phone
// reads the last numbers that each Mac sent to the hub. The meters are the
// last part of the screen: the read can give more or fewer windows than the
// skeleton has, and then nothing on the screen moves.
import { useMacProviders, usePlanUsageRead } from "@/api/limits"
import { codexSignInLine, limitMeters, skeletonMeters } from "@/api/limits-view"
import { useOtherMachines } from "@/api/other-machines"
import { useOwnMachine, type OwnMachine } from "@/api/own-machine"
import { readsMacRunner } from "@/api/runner-settings"
import { Meter } from "@/components/chat/meter"
import { PageHeader, SectionLabel } from "@/components/page"
import { Skeleton } from "@/components/ui/skeleton"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { useMinute } from "@/hooks/use-minute"
import { atDoor } from "@/lib/shell"
import { cn } from "@/lib/utils"

/** The parts of a meter card. The skeleton uses them too. */
const meterBox = {
  card: "flex flex-col rounded-xl border bg-card px-3.5 pt-3 pb-3.5",
  title: "text-xs leading-4 text-muted-foreground",
  value: "mt-1.5 text-2xl leading-8 font-medium tracking-tight num",
  meter: "mt-2 h-1.5",
  note: "mt-2.5 truncate text-xs leading-4 text-muted-foreground num",
}

/** The grid of the meters: a provider has two windows. */
const meterGrid = "mt-1 grid gap-3 sm:grid-cols-2"

/**
 * The inset of the label and the lines: the border and the padding of a
 * meter card, so their text lines up with the card text.
 */
const inset = "px-3.75"

const line = cn(inset, "mt-1 text-ui leading-5 text-muted-foreground")

/** The words that differ between the runner of the page and the hub. */
const wordsOf = (machine: OwnMachine, others: boolean) =>
  readsMacRunner || atDoor
    ? {
        // With more machines, the meters are the newest of all of them.
        label: others ? "Plan limits" : machine.label,
        failed: "The runner did not give its limits. The app asks again soon.",
        none: `No plan limits yet. Claude gives its limits after its first turn${others ? "" : ` on ${machine.inline}`}.`,
      }
    : {
        label: "Plan limits",
        failed: "The hub did not give the limits. The app asks again soon.",
        none: "No current plan limits. A paired Mac sends them after its next turn.",
      }

/**
 * The meters while the first read runs: two cards for each ready provider
 * that gives plan limits, from the provider list of the runner.
 */
function MetersSkeleton() {
  const cards = skeletonMeters(useMacProviders())
  if (cards === 0) return null
  return (
    <div className={meterGrid}>
      {Array.from({ length: cards }, (_, card) => (
        <div key={card} className={meterBox.card}>
          <span className="flex h-4 items-center">
            <Skeleton className="h-3 w-28" />
          </span>
          <span className="mt-1.5 flex h-8 items-center">
            <Skeleton className="h-6 w-14" />
          </span>
          <Skeleton className={meterBox.meter} />
          <span className="mt-2.5 flex h-4 items-center">
            <Skeleton className="h-3 w-24" />
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * Each current plan window of each provider, with its use and its reset time.
 * Claude gives its windows only after its first turn since the runner
 * started, so the section may be empty. A number that is not live is pale and
 * says how old it is.
 */
function PlanLimitsSection() {
  const { limits, failed } = usePlanUsageRead()
  const providers = useMacProviders()
  const words = wordsOf(useOwnMachine(), useOtherMachines().length > 0)
  const now = useMinute()
  const meters = limits === undefined ? null : limitMeters(limits, now)
  const signIn =
    meters !== null && !failed && codexSignInLine(providers, meters)
  return (
    <section data-panel="plan-limits" aria-busy={meters === null || undefined}>
      <div className={cn("flex h-7 items-center", inset)}>
        <SectionLabel>{words.label}</SectionLabel>
      </div>
      {meters === null ? (
        <MetersSkeleton />
      ) : failed ? (
        <p data-slot="limits-error" className={line}>
          {words.failed}
        </p>
      ) : meters.length === 0 ? (
        <p className={line}>{words.none}</p>
      ) : (
        <div className={meterGrid}>
          {meters.map((meter) => (
            <section
              key={meter.key}
              data-limit={meter.key}
              className={meterBox.card}
            >
              <h4 className={meterBox.title}>{meter.title}</h4>
              <div className="flex items-baseline justify-between gap-3">
                <span
                  className={cn(
                    meterBox.value,
                    meter.reached
                      ? "text-attn"
                      : meter.age !== null && "text-muted-foreground",
                  )}
                >
                  {meter.percent}%
                </span>
                {meter.age !== null && (
                  <span
                    data-slot="reading-age"
                    className="truncate text-xs leading-4 text-muted-foreground num"
                  >
                    Read {meter.age}
                  </span>
                )}
              </div>
              <Meter
                value={meter.percent}
                label={meter.title}
                className={cn(
                  meterBox.meter,
                  meter.age !== null && "opacity-50",
                )}
              />
              <p className={meterBox.note}>
                {meter.reached ? `Limit reached. ${meter.reset}` : meter.reset}
              </p>
            </section>
          ))}
        </div>
      )}
      {signIn && (
        <p
          data-slot="codex-sign-in"
          className={cn(line, meters.length > 0 && "mt-3")}
        >
          Sign in to Codex to see its limits.
        </p>
      )}
    </section>
  )
}

export function UsageScreen() {
  return (
    <div data-screen="usage" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" />
      <WorkspaceColumn>
        <PlanLimitsSection />
      </WorkspaceColumn>
    </div>
  )
}
