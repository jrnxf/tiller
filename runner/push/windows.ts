// The open windows of the Mac app, as a route for a reminder (automations spec
// 5.6). A window follows a stream of this runner and shows the alert through
// the shell. It counts only when the window says that the alert showed: a
// window can be frozen, and the system can refuse the alert.
//
// Two windows of one computer both get the reminder. Each one asks for it
// first, and one of them gets it. A claim that comes too late gets nothing, so
// no alert shows after the runner gave up on it.
import {
  alertMachineSchema,
  alertReportSchema,
  REMINDER_EVENT,
  type AlertAnswer,
  type AlertReport,
  type ReminderAlert,
} from "@jrnxf/tiller/chat/protocol"

/** How long a window has to claim a reminder. */
const CLAIM_MS = 3_000

/** How long it then has to show it. The shell gives up after 5s. */
const SHOW_MS = 10_000

/** A comment on the stream now and then, so a dead reader is found. */
const KEEPALIVE_MS = 15_000

/**
 * Who saw a reminder. `front`: the owner had the window in front and was at the
 * computer. `quiet`: the same, but no input says yet that they saw it. `shown`: the alert showed behind other windows, or on a computer
 * that nobody is at.
 */
export type Seen = "front" | "quiet" | "shown" | "nobody"

/** The answers of two computers: the first of these counts. */
const RANK: readonly Seen[] = ["front", "quiet", "shown", "nobody"]

export type AppWindows = {
  /** The answer of a path of the windows, or null for another path. */
  paths(request: Request, url: URL): Promise<Response | null>
  /** Gives a reminder to each open window. Settles with who saw it. */
  offer(reminder: ReminderAlert): Promise<Seen>
  /** True while a window is open whose last alert did not fail. */
  reaches(): boolean
  /** Ends each stream, and rejects each offer: nobody knows its end. */
  stop(): void
}

/** What became of a reminder at one computer. */
type Part = "offered" | "claimed" | "over"

type Offer = {
  parts: Map<string, Part>
  seen: Seen
  finish(): void
  timers: Set<ReturnType<typeof setTimeout>>
  reject(error: Error): void
}

type Reader = { machine: string; send(text: string): void; close(): void }

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

const ALERT_PATH = /^\/v1\/alerts\/([^/]+)$/

export function openWindows({
  onOpen,
  onQuiet,
  onSeen,
  claimMs = CLAIM_MS,
}: {
  /** A window opened: it can take the reminders that nobody saw. */
  onOpen: () => void
  /**
   * The owner in front of a reminder made no input since it came, and counts
   * as away after `ms`. With 0 they are away now.
   */
  onQuiet: (run: string, machine: string, ms: number) => void
  /** An input of the owner came after that. */
  onSeen: (run: string) => void
  claimMs?: number
}): AppWindows {
  const readers = new Set<Reader>()
  const offers = new Map<string, Offer>()
  /** The computers whose last alert the system refused. */
  const refused = new Set<string>()
  let stopped = false

  function follow(machine: string, request: Request): Response {
    const encoder = new TextEncoder()
    let close: (() => void) | null = null
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => controller.enqueue(encoder.encode(text))
        const reader: Reader = { machine, send, close: () => close?.() }
        const keepalive = setInterval(
          () => send(": keepalive\n\n"),
          KEEPALIVE_MS,
        )
        keepalive.unref()
        close = () => {
          close = null
          clearInterval(keepalive)
          readers.delete(reader)
          left(machine)
          try {
            controller.close()
          } catch {
            // The reader cancelled it.
          }
        }
        // A first event, so the window tries again soon after a cut.
        send("event: open\ndata: {}\n\n")
        readers.add(reader)
        request.signal.addEventListener("abort", () => close?.(), {
          once: true,
        })
      },
      cancel: () => close?.(),
    })
    onOpen()
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      },
    })
  }

  function end(offer: Offer, machine: string): void {
    offer.parts.set(machine, "over")
    if ([...offer.parts.values()].every((part) => part === "over")) {
      offer.finish()
    }
  }

  /** A computer with no window left claims nothing more. */
  function left(machine: string): void {
    if ([...readers].some((reader) => reader.machine === machine)) return
    for (const offer of offers.values()) {
      if (offer.parts.get(machine) === "offered") end(offer, machine)
    }
  }

  /** Gives up on the computers that did not get past `part` in time. */
  function limit(offer: Offer, ms: number, part: Part, only?: string): void {
    const timer = setTimeout(() => {
      offer.timers.delete(timer)
      for (const [machine, now] of offer.parts) {
        if (now !== part || (only ?? machine) !== machine) continue
        end(offer, machine)
      }
    }, ms)
    offer.timers.add(timer)
  }

  function report(run: string, said: AlertReport): AlertAnswer {
    const { machine } = said
    if (said.state === "shown") refused.delete(machine)
    if (said.state === "failed") refused.add(machine)
    const offer = offers.get(run)
    const sees = (seen: Seen) => {
      if (offer !== undefined && RANK.indexOf(seen) < RANK.indexOf(offer.seen))
        offer.seen = seen
    }
    // These come after the end of the part of the computer, and another one
    // can still have its own.
    if (said.state === "seen") {
      sees("front")
      onSeen(run)
      return { show: false }
    }
    if (said.state === "away") {
      onQuiet(run, machine, 0)
      return { show: false }
    }
    const part = offer?.parts.get(machine)
    if (offer === undefined || part === undefined) return { show: false }
    if (said.state === "claim") {
      if (part !== "offered") return { show: false }
      offer.parts.set(machine, "claimed")
      limit(offer, SHOW_MS, "claimed", machine)
      return { show: true }
    }
    if (said.state === "shown") {
      const quiet = said.front ? said.quiet : undefined
      if (quiet !== undefined) onQuiet(run, machine, quiet.ms)
      sees(quiet !== undefined ? "quiet" : said.front ? "front" : "shown")
    }
    end(offer, machine)
    return { show: false }
  }

  return {
    async paths(request, url) {
      if (url.pathname === "/v1/alerts/events" && request.method === "GET") {
        const machine = alertMachineSchema.safeParse(
          url.searchParams.get("machine"),
        )
        return machine.success && !stopped
          ? follow(machine.data, request)
          : problem(400, "machine_invalid", "Give the id of the computer.")
      }
      const run = ALERT_PATH.exec(url.pathname)?.[1]
      if (run === undefined || request.method !== "POST") return null
      const said = alertReportSchema.safeParse(
        await request.json().catch(() => null),
      )
      return said.success
        ? Response.json(report(run, said.data))
        : problem(400, "body_invalid", "The body is no report of an alert.")
    },

    offer(reminder) {
      if (stopped) return Promise.reject(new Error("The runner stops."))
      if (readers.size === 0) return Promise.resolve("nobody")
      const { promise, resolve, reject } = Promise.withResolvers<Seen>()
      const clear = () => {
        offers.delete(reminder.run)
        for (const timer of offer.timers) clearTimeout(timer)
      }
      const offer: Offer = {
        parts: new Map([...readers].map(({ machine }) => [machine, "offered"])),
        seen: "nobody",
        timers: new Set(),
        finish() {
          clear()
          resolve(offer.seen)
        },
        reject(error) {
          clear()
          reject(error)
        },
      }
      offers.set(reminder.run, offer)
      limit(offer, claimMs, "offered")
      const text = `event: ${REMINDER_EVENT}\ndata: ${JSON.stringify(reminder)}\n\n`
      for (const reader of readers) reader.send(text)
      return promise
    },

    reaches: () => [...readers].some(({ machine }) => !refused.has(machine)),

    stop() {
      stopped = true
      for (const offer of offers.values()) {
        offer.reject(new Error("The runner stopped during the alert."))
      }
      for (const reader of readers) reader.close()
    },
  }
}
