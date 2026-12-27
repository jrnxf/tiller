// The 24h cards of the host (spec 7), under the Host card of the Machines
// screen (desktop shell spec 5.13). Two hero cards hold the CPU and the
// memory. Three small cards hold the rest. Each of these cards has a 24 h
// sparkline.
// The Relay card under them shows the puller of the relay (M2 spec 5.2): the
// one part of the event path that no other screen shows.
import * as React from "react"

import {
  diskState,
  formatBytes,
  sparkline,
  uptimeLine,
  uptimeWords,
} from "@/api/machine-view"
import { Badge } from "@/components/ui/badge"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type {
  ApiMachineSample,
  ApiRelay,
  ApiRelayOutcome,
  MachineResponse,
} from "@platform/http/api-types"

const WINDOW_MS = 24 * 3_600_000
/** One sample comes each 5 minutes. A longer gap is a stop of the service. */
const GAP_MS = 7.5 * 60_000
/** The points of a line: one for 15 minutes in a hero card, one for 30. */
const HERO_POINTS = 96
const SMALL_POINTS = 48

// Two hero cards in a row, or one under the other. Three small cards in a
// row, or two and one. No row has a hole: the last small card and the Relay
// card take the rest of their row.
const heroGrid = "grid grid-cols-1 gap-3 @[40rem]/machine:grid-cols-2"
const smallGrid = "mt-3 grid grid-cols-2 gap-3 @[40rem]/machine:grid-cols-3"

// The parts of the two cards. The skeleton of the screen uses them too, so
// its cards have the size of the real ones.
export const machineCard = {
  hero: "flex flex-col rounded-xl border bg-card p-4",
  small: "@container/card rounded-xl border bg-card px-3.5 py-3",
  head: "flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5",
  title: "text-[0.8125rem] leading-5 font-medium whitespace-nowrap",
  meta: "text-xs leading-5 whitespace-nowrap text-muted-foreground num",
  heroValue: "mt-3 flex flex-wrap items-baseline gap-x-2",
  heroChart: "mt-3 h-11",
  heroNote:
    "mt-2.5 border-t pt-2.5 text-xs leading-5 text-pretty text-muted-foreground num",
  smallValue: "mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1",
  // A narrow card has the chart on its own line, as wide as the card.
  smallChart:
    "h-5 shrink-0 basis-full @[12.5rem]/card:ml-auto @[12.5rem]/card:w-18 @[12.5rem]/card:basis-auto",
}

// The parts of the Relay card. It is as wide as the grid, with a bar and a
// note of its own.
export const relayCard = {
  card: cn(machineCard.small, "col-span-full"),
  value: "mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1",
  bar: "mt-2.5 flex h-2 gap-0.5 overflow-hidden rounded-sm",
  mark: "mr-1 inline-block size-2 rounded-[2px]",
  flags: "flex flex-wrap items-center gap-1.5",
  legend:
    "mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs leading-5 text-muted-foreground num",
  // One line. A long text is cut at its end.
  note: "mt-2 truncate border-t pt-2 text-xs leading-5 text-muted-foreground num",
}

/** The texts of the Relay card that the skeleton holds a place for. */
export const relayText = {
  unit: "last good pull",
  window: "in the last hour",
  working: "Pull working",
}

/** The flag of the pull. A failing pull names the HTTP status it got. */
export function pullFlag(pull: Extract<ApiRelay, { status: "on" }>["pull"]): {
  text: string
  failing: boolean
} {
  switch (pull.state) {
    case "waiting":
      return { text: "No pull yet", failing: false }
    case "working":
      return { text: relayText.working, failing: false }
    case "failing":
      return {
        text:
          pull.httpStatus === null
            ? "Pull failing: no status"
            : `Pull failing: HTTP ${pull.httpStatus}`,
        failing: true,
      }
  }
}

/** The sentences under the hero charts. The skeleton has their length. */
export const heroNote = {
  cpu: (peak: string, load5: string, load15: string) =>
    `The peak of 24h is ${peak}. The load over 5m is ${load5}, over 15m ${load15}.`,
  memory: (low: string, service: string) =>
    `The lowest of 24h is ${low}. The service uses ${service}.`,
}

const sparkBox = "block size-full text-foreground/70"

/** The line of a measured value in a 100 by 40 box, with a pale area under it. */
function LineSpark({
  line,
  area,
}: {
  line: string
  /** The area under the line, for an amount that counts from zero. */
  area?: string
}) {
  return (
    <svg
      data-sparkline="line"
      aria-hidden
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      // A point at the edge of the box keeps its whole stroke.
      className={cn(sparkBox, "overflow-visible")}
    >
      {area && <path d={area} fill="currentColor" fillOpacity={0.08} />}
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function HeroCard({
  name,
  title,
  meta,
  value,
  unit,
  chart,
  note,
}: {
  name: string
  title: string
  meta: React.ReactNode
  value: React.ReactNode
  unit: React.ReactNode
  chart: React.ReactNode
  note: React.ReactNode
}) {
  return (
    <section
      data-card={name}
      data-slot="machine-card"
      aria-label={title}
      className={machineCard.hero}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>{title}</h4>
        <span className={machineCard.meta}>{meta}</span>
      </div>
      <div className={machineCard.heroValue}>
        <span
          data-value={name}
          className="text-4xl leading-10 font-medium tracking-tight whitespace-nowrap num"
        >
          {value}
        </span>
        <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground">
          {unit}
        </span>
      </div>
      <div className={machineCard.heroChart}>{chart}</div>
      <p className={machineCard.heroNote}>{note}</p>
    </section>
  )
}

function SmallCard({
  name,
  title,
  meta,
  value,
  unit,
  chart,
  className,
}: {
  name: string
  title: string
  meta?: React.ReactNode
  value: React.ReactNode
  unit?: React.ReactNode
  chart: React.ReactNode
  className?: string
}) {
  return (
    <section
      data-card={name}
      data-slot="machine-card"
      aria-label={title}
      className={cn(machineCard.small, className)}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>{title}</h4>
        {meta && <span className={machineCard.meta}>{meta}</span>}
      </div>
      <div className={machineCard.smallValue}>
        <span className="text-lg leading-6 font-medium whitespace-nowrap num">
          {value}
        </span>
        {unit && (
          <span className="text-xs whitespace-nowrap text-muted-foreground num">
            {unit}
          </span>
        )}
        <div className={machineCard.smallChart}>{chart}</div>
      </div>
    </section>
  )
}

const flagTone = {
  attn: "bg-attn-soft text-attn",
  bad: undefined,
  off: "bg-muted text-muted-foreground",
}

function Flag({
  children,
  tone,
}: {
  children: React.ReactNode
  tone: keyof typeof flagTone
}) {
  return (
    <Badge
      variant={tone === "bad" ? "destructive" : "secondary"}
      className={flagTone[tone]}
    >
      {children}
    </Badge>
  )
}

/**
 * The outcomes of a message of the relay, in the order of the bar. Started,
 * repeat and ignored are normal: a repeat is a delivery that came two times,
 * and an ignored event is one that the agent does not want. The other three
 * are problems, and all three have the amber of a state that needs a look.
 */
const RELAY_OUTCOMES: {
  kind: ApiRelayOutcome
  problem: boolean
  fill: string
}[] = [
  { kind: "started", problem: false, fill: "bg-foreground/75" },
  { kind: "repeat", problem: false, fill: "bg-foreground/25" },
  { kind: "ignored", problem: false, fill: "bg-foreground/25" },
  { kind: "rejected", problem: true, fill: "bg-attn" },
  { kind: "busy", problem: true, fill: "bg-attn" },
  { kind: "error", problem: true, fill: "bg-attn" },
]

const HOUR_MS = 3_600_000

const ageWords = (ms: number) =>
  `${uptimeWords(Math.max(0, Math.floor(ms / 1000)))} ago`

/**
 * The age of a time of the host, with its own tick. `ms` is the age when
 * the data came, by the clock of the host. The clock of the browser only
 * counts on from `since`, so a browser with a wrong clock shows the right age.
 */
function Age({ ms, since }: { ms: number; since: number }) {
  return <>{ageWords(ms + useNow() - since)}</>
}

/**
 * The puller of the relay: the last good pull, the messages of the last
 * hour as one bar split by outcome, and the last error under a rule. A puller
 * that stops makes no sound, so this card is where the owner sees it.
 */
function RelayCard({
  relay,
  atMs,
  since,
}: {
  relay: ApiRelay
  /** The time of the host when it gave the data, in ms. */
  atMs: number
  /** The time of the browser when the data came, in ms. */
  since: number
}) {
  const age = (iso: string) => <Age ms={atMs - Date.parse(iso)} since={since} />
  if (relay.status === "off") {
    return (
      <section
        data-card="relay"
        data-slot="machine-card"
        aria-label="Relay"
        className={relayCard.card}
      >
        <div className={machineCard.head}>
          <h4 className={machineCard.title}>Relay</h4>
          <Flag tone="off">Off</Flag>
        </div>
        <div className={relayCard.value}>
          <span className="text-lg leading-6 font-medium whitespace-nowrap">
            Off
          </span>
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            not in use
          </span>
        </div>
        <p className={relayCard.note}>
          No part of this version reads the relay.
        </p>
      </section>
    )
  }

  const counted = RELAY_OUTCOMES.map((outcome) => ({
    ...outcome,
    count: relay.lastHour[outcome.kind],
  }))
  const problems = counted
    .filter((outcome) => outcome.problem)
    .reduce((sum, outcome) => sum + outcome.count, 0)
  const drawn = counted.filter((outcome) => outcome.count > 0)
  const pull = pullFlag(relay.pull)
  // A refusal while the pull works is one of the acknowledge.
  const ackRefused = relay.refusedSince !== null && !pull.failing
  const refused = relay.refusedSince !== null
  const error = relay.lastError
  // An old error is history. A new one, or a refusal that goes on, is amber.
  const hot =
    refused || (error !== null && atMs - Date.parse(error.at) < HOUR_MS)
  return (
    <section
      data-card="relay"
      data-slot="machine-card"
      aria-label="Relay"
      className={relayCard.card}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>Relay</h4>
        <div className={relayCard.flags}>
          {problems > 0 && (
            <Flag tone="attn">
              {problems} {problems === 1 ? "problem" : "problems"}
            </Flag>
          )}
          {/* One flag for the state of the calls, so the head holds two
              flags at most and stays on one line at phone width, as its
              skeleton does. */}
          <Flag tone={pull.failing || ackRefused ? "attn" : "off"}>
            <span data-relay-pull className="num">
              {ackRefused ? "Acknowledge refused" : pull.text}
            </span>
          </Flag>
        </div>
      </div>
      <div className={relayCard.value}>
        <span className="text-lg leading-6 font-medium whitespace-nowrap num">
          {relay.lastGoodPullAt ? age(relay.lastGoodPullAt) : "None yet"}
        </span>
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {relayText.unit}
        </span>
      </div>
      {/* The legend under the bar holds each count as text. With no message
          the bar is an empty track. */}
      <div
        aria-hidden
        data-relay-bar
        className={cn(relayCard.bar, drawn.length === 0 && "bg-muted")}
      >
        {drawn.map((outcome) => (
          <i
            key={outcome.kind}
            data-outcome={outcome.kind}
            // One problem beside many normal messages still shows.
            className={cn("block h-full min-w-1", outcome.fill)}
            style={{ flex: `${outcome.count} 0 0` }}
          />
        ))}
      </div>
      <div className={relayCard.legend}>
        {counted
          // A problem that did not happen has no place in the legend.
          .filter((outcome) => !outcome.problem || outcome.count > 0)
          .map((outcome) => (
            <span key={outcome.kind} className="whitespace-nowrap">
              <i aria-hidden className={cn(relayCard.mark, outcome.fill)} />
              <b
                className={cn(
                  "font-medium",
                  outcome.problem ? "text-attn" : "text-foreground",
                )}
              >
                {outcome.count}
              </b>{" "}
              {outcome.kind}
            </span>
          ))}
        <span className="whitespace-nowrap">{relayText.window}</span>
      </div>
      <p className={cn(relayCard.note, hot && "text-attn")} title={error?.text}>
        {error ? (
          // The age stands before the text, so it stays in view when the end
          // of the text is cut.
          <>
            Last error, {age(error.at)}: {error.text}
          </>
        ) : (
          "No error since the service started."
        )}
      </p>
    </section>
  )
}

/**
 * The 24h cards of the host: the details under the Host card of the
 * Machines screen (desktop shell spec 5.13).
 */
export function HostMetrics({
  data,
  since,
}: {
  data: MachineResponse
  /** The time of the browser when the data came, in ms. */
  since: number
}) {
  return (
    <div data-slot="host-metrics" className="@container/machine grid gap-y-0">
      <Cards data={data} since={since} />
    </div>
  )
}

type Pick = (sample: ApiMachineSample) => number | null

function Cards({
  data,
  since,
}: {
  data: MachineResponse
  /** The time of the browser when the data came, in ms. */
  since: number
}) {
  const span = { endMs: Date.parse(data.at), windowMs: WINDOW_MS }
  // An amount counts from zero and has an area. A trend has only its line.
  const amount = (pick: Pick, keep: "max" | "min", top = 0) => (
    <LineSpark
      {...sparkline(data.samples, pick, {
        ...span,
        buckets: HERO_POINTS,
        keep,
        zero: true,
        top,
      })}
    />
  )
  const trend = (pick: Pick, keep: "max" | "min") => (
    <LineSpark
      line={
        sparkline(data.samples, pick, { ...span, buckets: SMALL_POINTS, keep })
          .line
      }
    />
  )
  const peak = (pick: (s: ApiMachineSample) => number) =>
    Math.max(...data.samples.map(pick))
  const low = (pick: (s: ApiMachineSample) => number) =>
    Math.min(...data.samples.map(pick))
  const has = data.samples.length > 0
  const disk = data.disk ? diskState(data.disk) : null
  const restarted = data.uptime.seconds < 86_400
  return (
    <>
      <div className={heroGrid}>
        <HeroCard
          name="cpu"
          title="CPU"
          meta={`${data.cpu.cpus} ${data.cpu.cpus === 1 ? "CPU" : "CPUs"}`}
          value={data.cpu.load1.toFixed(2)}
          unit="load, 1m"
          // A load under 1 keeps one CPU free, so the line stays low.
          chart={amount((s) => s.load1, "max", 1)}
          note={
            has
              ? heroNote.cpu(
                  peak((s) => s.load1).toFixed(2),
                  data.cpu.load5.toFixed(2),
                  data.cpu.load15.toFixed(2),
                )
              : "No sample yet."
          }
        />
        <HeroCard
          name="memory"
          title="Memory"
          meta={`${formatBytes(data.memory.totalBytes)} in all`}
          value={formatBytes(data.memory.freeBytes)}
          unit="free"
          // The line keeps the lows: the note names the lowest value.
          chart={amount((s) => s.freeMemoryBytes, "min")}
          note={
            has
              ? heroNote.memory(
                  formatBytes(low((s) => s.freeMemoryBytes)),
                  formatBytes(data.memory.serviceBytes),
                )
              : "No sample yet."
          }
        />
      </div>

      <div className={smallGrid}>
        <SmallCard
          name="disk"
          title="Disk"
          meta={disk?.low ? <Flag tone="attn">Low</Flag> : undefined}
          value={data.disk ? formatBytes(data.disk.freeBytes) : "No data"}
          unit={disk ? `free, ${disk.percent}%` : undefined}
          chart={trend((s) => s.diskFreeBytes, "min")}
        />
        <SmallCard
          name="postgres"
          title="Postgres"
          meta={
            data.postgres.up ? (
              `v${data.postgres.version}`
            ) : (
              <Flag tone="bad">Down</Flag>
            )
          }
          value={
            data.postgres.up ? formatBytes(data.postgres.sizeBytes) : "No data"
          }
          chart={trend((s) => s.dbBytes, "max")}
        />
        <SmallCard
          name="uptime"
          className="col-span-full @[40rem]/machine:col-span-1"
          title="Uptime"
          meta={restarted ? <Flag tone="attn">Restarted</Flag> : undefined}
          value={uptimeWords(data.uptime.seconds)}
          unit={data.version ? `v${data.version}` : undefined}
          chart={
            <LineSpark
              line={uptimeLine(data.samples, {
                ...span,
                gapMs: GAP_MS,
                startedAtMs: Date.parse(data.uptime.startedAt),
              })}
            />
          }
        />
        <RelayCard relay={data.relay} atMs={span.endMs} since={since} />
      </div>
    </>
  )
}
