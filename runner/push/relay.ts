// The second way to Apple (docs/relay.md): the relay of the publisher sends the
// alerts of the app from the App Store, for an owner with no push key. It is
// off until the owner turns it on in Settings.
//
// The relay has to know the push tokens of the phones. A push to a token that
// it does not know writes the whole list first. A look each minute takes the
// tokens away that are over.
import { generateKeyPairSync } from "node:crypto"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import {
  LIVE_TOPIC_SUFFIX,
  type AppleOutcome,
  type AppleRequest,
} from "../../shared/notify/apple-request"
import {
  RELAY_APP,
  RELAY_TOKENS,
  relayOutcomeSchema,
  relayRefusalSchema,
  type RelayPush,
  type RelayRefusalCode,
  type RelayToken,
  type RelayTokens,
} from "../../shared/relay/contract"
import { machineOf, signCall, slotOf } from "../../shared/relay/signed-request"
import { writeSecretFile } from "./secret-file"

import type { AppleRelayState } from "@jrnxf/tiller/chat/protocol"

import type { AppleSender } from "./apple"

/**
 * The address of the relay of the publisher. Null until it runs
 * (docs/relay.md): this build then has no switch and makes no request.
 */
export const RELAY_URL: string | null = null

/** The file in the data folder. It is gone while the relay is off. */
export const RELAY_FILE = "relay.json"

/** Longer than the wait of the relay for Apple. */
const CALL_LIMIT_MS = 15_000
const LOOK_EVERY_MS = 60_000
/** The relay forgets a machine that is silent for 90 days. */
const SYNC_EVERY_MS = 24 * 60 * 60 * 1000
/** How long a turn off waits for the relay before it answers. */
const LEAVE_WAIT_MS = 3_000

const NO_ANSWER = "The relay does not answer."

const savedSchema = z.object({
  /** The Ed25519 key of this machine, in the words of a JWK. */
  key: z.object({ x: z.string(), d: z.string() }),
  /** False while the relay still has to remove this machine. */
  on: z.boolean(),
})
type Saved = z.infer<typeof savedSchema>

/**
 * What a problem holds back. An update of a Live Activity has priority 5, and
 * the relay stops these before an alert.
 */
type Part = "list" | "push" | "update"

/** The limits that are lower for an update. */
const UPDATE_LIMITS = new Set<RelayRefusalCode | null>(["day", "minute"])

/** A refusal of the relay that can end within the next minutes. */
const ENDS_SOON = new Set<RelayRefusalCode>(["apple", "busy", "minute"])

type Problem = {
  message: string
  /** Null when the relay did not answer. */
  code: RelayRefusalCode | null
  /** When a limit ends, or null. */
  until: number | null
}

export type Relay = Pick<AppleSender, "send" | "close"> & {
  isOn(): boolean
  /** Null in a build with no relay. */
  state(): AppleRelayState | null
  /** Why the relay did not take this machine, or null when it did. */
  turnOn(): Promise<string | null>
  /**
   * No push goes out from now on. The relay then removes this machine, and the
   * promise waits a short time for it. With no answer, it is asked again.
   */
  turnOff(): Promise<void>
  /** Gives the relay the tokens that it needs now. */
  check(): void
}

function load(file: string): Saved | null {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  try {
    return savedSchema.parse(JSON.parse(text))
  } catch {
    // The text of the error can hold a part of the file.
    console.error(`${file} holds no key for the relay.`)
    return null
  }
}

function newKey(): Saved["key"] {
  const { d, x } = generateKeyPairSync("ed25519").privateKey.export({
    format: "jwk",
  })
  return savedSchema.shape.key.parse({ d, x })
}

const failed = (message: string, again: boolean): AppleOutcome => ({
  state: "failed",
  message,
  again,
})

const outcomeOf = ({ code, message }: Problem) =>
  failed(message, code === null || ENDS_SOON.has(code))

export function openRelay(options: {
  folder: string
  /** The address of the relay, or null for none. */
  url: string | null
  /** The tokens that a push can go to. The first ones count the most. */
  tokens: () => RelayToken[]
  now?: () => number
  limitMs?: number
  lookMs?: number
}): Relay {
  const file = join(options.folder, RELAY_FILE)
  const now = options.now ?? Date.now
  const limitMs = options.limitMs ?? CALL_LIMIT_MS
  const base = options.url === null ? null : new URL(options.url)

  let saved = base === null ? null : load(file)
  /** What the relay has: the slots, and the list that made them. */
  let known: { slots: Set<string>; list: string; at: number } | null = null
  let fault: (Problem & { of: Part }) | null = null
  const stop = new AbortController()
  const running = new Set<Promise<unknown>>()

  function save(next: Saved | null): void {
    if (next === null) rmSync(file, { force: true })
    else writeSecretFile(file, next)
    saved = next
  }

  /** The requests that change the list go one after the other. */
  let turn: Promise<unknown> = Promise.resolve()
  function inTurn<Value>(work: () => Promise<Value>): Promise<Value> {
    const next = turn.then(work)
    turn = next.catch(() => undefined)
    return next
  }

  function track<Value>(work: Promise<Value>): Promise<Value> {
    running.add(work)
    const done = () => running.delete(work)
    work.then(done, done)
    return work
  }

  /** One signed request. It gives the answer, or why there is none. */
  async function call(
    method: "PUT" | "POST" | "DELETE",
    under: string,
    body?: RelayTokens | RelayPush,
  ): Promise<{ value: unknown } | { problem: Problem }> {
    const none = { problem: { message: NO_ANSWER, code: null, until: null } }
    if (base === null || saved === null) return none
    const { d, x } = saved.key
    const path = `/m/${await machineOf(x)}${under}`
    const text = body === undefined ? "" : JSON.stringify(body)
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", d, x },
      "Ed25519",
      false,
      ["sign"],
    )
    const authorization = await signCall(
      { host: base.host, method, path, body: text },
      { key: x, privateKey, time: Date.now() },
    )
    let status: number
    let value: unknown
    try {
      const answer = await fetch(new URL(path, base), {
        method,
        headers: { authorization },
        ...(text === "" ? {} : { body: text }),
        redirect: "manual",
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(limitMs)]),
      })
      status = answer.status
      value = await answer.json()
    } catch {
      return none
    }
    if (status === 200) return { value }
    const said = relayRefusalSchema.safeParse(value)
    if (!said.success) return none
    const { code, message, until = null } = said.data
    return { problem: { code, message, until } }
  }

  function wanted() {
    const byToken = new Map(options.tokens().map((one) => [one.token, one]))
    const tokens = [...byToken.values()].slice(0, RELAY_TOKENS)
    return { tokens, list: JSON.stringify(tokens) }
  }

  /** Writes the whole list. */
  async function put(): Promise<Problem | null> {
    const { list, tokens } = wanted()
    const answer = await call("PUT", "", { tokens })
    if ("problem" in answer) {
      fault = { ...answer.problem, of: "list" }
      return answer.problem
    }
    const slots = await Promise.all(tokens.map(({ token }) => slotOf(token)))
    known = { slots: new Set(slots), list, at: now() }
    // A list that works says nothing about a push that Apple refused.
    if (fault?.of === "list" || fault?.code === null) fault = null
    return null
  }

  /** Asks the relay to remove this machine. */
  async function leave(): Promise<void> {
    if (saved === null || saved.on) return
    const answer = await call("DELETE", "")
    if ("problem" in answer) {
      fault = { ...answer.problem, of: "list" }
      return
    }
    known = null
    fault = null
    save(null)
    console.log("The relay removed this machine.")
  }

  /** The limit that holds this part now, or null. */
  const limitOf = (of: Part) =>
    fault !== null && fault.of === of && (fault.until ?? 0) > now()
      ? fault
      : null

  function look(): void {
    if (saved === null || stop.signal.aborted || limitOf("list") !== null) {
      return
    }
    const work = inTurn(async () => {
      if (saved === null) return
      if (!saved.on) return leave()
      const age = now() - (known?.at ?? 0)
      if (known?.list === wanted().list && age >= 0 && age < SYNC_EVERY_MS) {
        return
      }
      await put()
    })
    track(work).catch((error: unknown) => {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`The relay did not get the phones: ${text}`)
    })
  }

  async function sendOne(request: AppleRequest): Promise<AppleOutcome> {
    const { environment: _, topic, token, ...push } = request
    if (topic.replace(LIVE_TOPIC_SUFFIX, "") !== RELAY_APP) {
      return failed(
        "The relay sends to the app from the App Store only. This phone has another build, which needs an Apple push key.",
        false,
      )
    }
    const slot = await slotOf(token)
    const isUpdate = request.priority === 5
    for (let tries = 0; ; tries += 1) {
      if (stop.signal.aborted) return failed("the runner stops", true)
      const limit = limitOf("push") ?? (isUpdate ? limitOf("update") : null)
      if (limit !== null) return outcomeOf(limit)
      const isKnown = () => tries === 0 && known?.slots.has(slot) === true
      if (!isKnown()) {
        const problem = await inTurn(async () => (isKnown() ? null : put()))
        if (problem !== null) return outcomeOf(problem)
        // Without this, the relay refuses it, and Settings says that no alert
        // goes out.
        if (known?.slots.has(slot) !== true) {
          return failed(
            `The relay takes ${RELAY_TOKENS} push tokens of a machine, and this one is not one of them`,
            false,
          )
        }
      }
      if (saved?.on !== true) return failed("the relay is off", false)
      const answer = await call("POST", "/push", { ...push, slot })
      if ("problem" in answer) {
        const { problem } = answer
        const isLost = problem.code === "token" || problem.code === "machine"
        if (isLost && tries === 0) continue
        const of =
          isUpdate && UPDATE_LIMITS.has(problem.code) ? "update" : "push"
        fault = { ...problem, of }
        // The stop cut it off, so it can have come.
        return stop.signal.aborted
          ? failed("the runner stopped", false)
          : outcomeOf(problem)
      }
      const outcome = relayOutcomeSchema.safeParse(answer.value)
      if (!outcome.success) return failed(NO_ANSWER, false)
      // An alert that goes out does not end the limit of the updates.
      if (isUpdate || limitOf("update") === null) fault = null
      // The relay forgot the token too. The phone can bring it back.
      if (outcome.data.state === "gone") known?.slots.delete(slot)
      return outcome.data
    }
  }

  const looks = setInterval(look, options.lookMs ?? LOOK_EVERY_MS)
  looks.unref()

  return {
    isOn: () => saved?.on === true,
    state() {
      if (base === null) return null
      const isOver = fault?.until != null && fault.until <= now()
      return {
        on: saved?.on === true,
        leaving: saved?.on === false,
        fault:
          saved === null || fault === null || isOver
            ? null
            : {
                message: fault.message,
                until: fault.until,
                alertsGoOut: fault.of === "update",
              },
      }
    },
    turnOn: () =>
      track(
        inTurn(async () => {
          if (saved?.on === true) return null
          const before = saved
          // On the disk first: with a lost answer, the relay has a machine
          // that somebody must remove.
          const { key } = before ?? { key: newKey() }
          save({ key, on: false })
          const problem = await put()
          if (problem === null) {
            save({ key, on: true })
            console.log("The relay is on.")
            return null
          }
          if (problem.code !== null && before === null) save(null)
          return problem.message
        }),
      ),
    async turnOff() {
      if (saved?.on !== true) return
      save({ ...saved, on: false })
      fault = null
      console.log("The relay is off.")
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        track(inTurn(leave)),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, LEAVE_WAIT_MS)
        }),
      ])
      clearTimeout(wait)
    },
    check: look,
    send: (request) =>
      track(sendOne(request)).catch(() =>
        failed("the request could not be made", false),
      ),
    async close() {
      clearInterval(looks)
      stop.abort()
      await Promise.allSettled(running)
    },
  }
}
