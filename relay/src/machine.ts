// One machine at the relay: its push tokens and its counts of today. Nothing
// here holds a text of an alert. The Worker checked the signature of each call
// before (./relay.ts).
//
// A stored row costs more than a request. So most pushes write nothing: the ids
// and the count of the minute are in memory, and the count of the day goes to
// the storage in steps. Cloudflare takes an object with no work out of memory
// after some seconds. docs/relay.md says what that allows.
import { DurableObject } from "cloudflare:workers"

import { RELAY_CLOCK_MS } from "../../shared/relay/signed-request"

import type {
  RelayPush,
  RelayRefusal,
  RelayToken,
} from "../../shared/relay/contract"
import type { Env } from "./env"

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** First values, with no data of real use behind them. */
const PUSHES_A_MINUTE = 60
const PUSHES_A_DAY = 2000
/**
 * The part of both limits that updates of a Live Activity can use. A busy day
 * has more of them than the limit, and an alert must still go out.
 */
const UPDATE_SHARE = 3 / 4
/** How many writes count the pushes of a day up to its limit. */
const DAY_STEPS = 40
/** Tokens that come. A Live Activity brings one of its own. */
const CHANGES_A_DAY = 500
/** Tokens that never were good. Too many cost the trust of Apple in the key. */
const BAD_TOKENS_A_DAY = 3
/** A runner writes its list each day. After this time its tokens go. */
const UNUSED_MS = 90 * DAY_MS

type State = {
  /** By slot. Null after the runner turned the relay off. */
  tokens: Record<string, RelayToken> | null
  /** When the last list came. */
  seen: number
  /** The time of the runner in its last list. An older list is a copy. */
  listTime: number
  day: { start: number; pushes: number; changes: number; bad: number }
}
type Live = State & { tokens: Record<string, RelayToken> }

/** The one-use id of a request, and the time of the runner in it. */
export type Call = { id: string; time: number }

const refuse = (
  code: RelayRefusal["code"],
  message: string,
  until?: number,
): RelayRefusal => ({
  code,
  message,
  ...(until === undefined ? {} : { until }),
})

const isCopy = () => refuse("copy", "The relay did this request before.")

const today = (now: number) => ({
  start: now - (now % DAY_MS),
  pushes: 0,
  changes: 0,
  bad: 0,
})

const isLive = (state: State | null): state is Live =>
  state !== null && state.tokens !== null

export class Machine extends DurableObject<Env> {
  /** The ids of the last pushes, with the time when each one is too old. */
  readonly #ids = new Map<string, number>()
  #minute = { start: 0, pushes: 0 }

  #read(now: number): State | null {
    const state = this.ctx.storage.kv.get<State>("state")
    if (state === undefined) return null
    if (now - state.day.start >= DAY_MS) state.day = today(now)
    return state
  }

  #write(state: State): void {
    this.ctx.storage.kv.put("state", state)
  }

  /**
   * Takes the whole list of tokens. A new machine needs `mayMake`: the Worker
   * asks its switch and its limit first.
   */
  async sync(
    { time }: Call,
    tokens: Record<string, RelayToken>,
    mayMake: boolean,
  ): Promise<RelayRefusal | null> {
    const now = Date.now()
    const old = this.#read(now)
    if (old !== null && time <= old.listTime) return isCopy()
    if (!isLive(old) && !mayMake) {
      return refuse("machine", "The relay does not know this machine.")
    }
    const had = old?.tokens ?? {}
    const day = old?.day ?? today(now)
    // One that goes does not count: a removed phone must leave the list always.
    for (const [slot, { environment }] of Object.entries(tokens)) {
      if (had[slot]?.environment !== environment) day.changes += 1
    }
    if (day.changes > CHANGES_A_DAY) {
      return refuse(
        "changes",
        "This machine changed its phones too often today.",
        day.start + DAY_MS,
      )
    }
    this.#write({ tokens, day, seen: now, listTime: time })
    // One that is there looks at `seen` when it comes. So a list costs no
    // second write.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(now + UNUSED_MS)
    }
    return null
  }

  /** The token for one push, when the limits of the machine allow it. */
  admit(
    { id, time }: Call,
    { priority, slot }: Pick<RelayPush, "priority" | "slot">,
  ): RelayRefusal | RelayToken {
    const now = Date.now()
    const state = this.#read(now)
    if (!isLive(state)) {
      return refuse("machine", "The relay does not know this machine.")
    }
    for (const [old, until] of this.#ids) {
      if (until < now) this.#ids.delete(old)
    }
    if (this.#ids.has(id)) return isCopy()
    const token = state.tokens[slot]
    if (token === undefined) {
      return refuse("token", "The relay does not know this phone.")
    }
    const { day } = state
    if (day.bad >= BAD_TOKENS_A_DAY) {
      return refuse(
        "bad-tokens",
        "Apple refused too many phones of this machine today.",
        day.start + DAY_MS,
      )
    }
    // The runner sends each alert with priority 10, and a start or an end too.
    const isUpdate = priority === 5
    const share = isUpdate ? UPDATE_SHARE : 1
    const what = isUpdate ? "Lock Screen updates" : "alerts"
    const limit = this.#dayLimit()
    if (day.pushes >= limit * share) {
      return refuse(
        "day",
        `This machine sent too many ${what} today.`,
        day.start + DAY_MS,
      )
    }
    if (now - this.#minute.start >= MINUTE_MS) {
      this.#minute = { start: now, pushes: 0 }
    }
    if (this.#minute.pushes >= PUSHES_A_MINUTE * share) {
      return refuse(
        "minute",
        `This machine sent too many ${what} in a minute.`,
        this.#minute.start + MINUTE_MS,
      )
    }
    this.#minute.pushes += 1
    this.#ids.set(id, time + RELAY_CLOCK_MS)
    // One push in `step` counts for all of them, by chance. A count in memory
    // would be lost each time that the object leaves the memory, so a slow
    // machine would have no limit.
    const step = Math.ceil(limit / DAY_STEPS)
    if (Math.random() * step < 1) {
      day.pushes += step
      this.#write(state)
    }
    return token
  }

  /** The owner can change it with no deploy. */
  #dayLimit(): number {
    const { PUSHES_A_DAY: text = "" } = this.env
    return /^\d+$/.test(text) ? Number(text) : PUSHES_A_DAY
  }

  /** Apple takes this token no more. `wasGood` is false when it never did. */
  drop(slot: string, wasGood: boolean): void {
    const state = this.#read(Date.now())
    if (!isLive(state) || state.tokens[slot] === undefined) return
    delete state.tokens[slot]
    if (!wasGood) state.day.bad += 1
    this.#write(state)
  }

  /** The runner turned the relay off. Only the time stays, for some minutes. */
  async remove({ time }: Call): Promise<RelayRefusal | null> {
    const now = Date.now()
    const state = this.#read(now)
    if (!isLive(state)) return null
    if (time <= state.listTime) return isCopy()
    this.#write({ ...state, tokens: null, listTime: time })
    await this.ctx.storage.setAlarm(now + 2 * RELAY_CLOCK_MS)
    return null
  }

  override async alarm(): Promise<void> {
    const now = Date.now()
    const state = this.#read(now)
    if (isLive(state) && now - state.seen < UNUSED_MS) {
      await this.ctx.storage.setAlarm(state.seen + UNUSED_MS)
      return
    }
    await this.ctx.storage.deleteAll()
  }
}
