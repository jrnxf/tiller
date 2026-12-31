// One machine at the relay: its push tokens, its counts of today and the ids of
// its last requests. Nothing here holds a text of an alert. The Worker checked
// the signature of each call before (./relay.ts).
import { DurableObject } from "cloudflare:workers"

import { RELAY_CLOCK_MS } from "../../shared/relay/signed-request"

import type { RelayRefusal, RelayToken } from "../../shared/relay/contract"
import type { Env } from "./env"

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** First values, with no data of real use behind them. */
const PUSHES_A_MINUTE = 60
const PUSHES_A_DAY = 2000
/** Tokens that come or go. A Live Activity brings one of its own. */
const CHANGES_A_DAY = 500
/** Tokens that never were good. Too many cost the trust of Apple in the key. */
const BAD_TOKENS_A_DAY = 3
/** A runner calls each day. After this time its tokens go. */
const UNUSED_MS = 90 * DAY_MS

type State = {
  /** By slot. */
  tokens: Record<string, RelayToken>
  seen: number
  minute: { start: number; pushes: number }
  day: { start: number; pushes: number; changes: number; bad: number }
}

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

const today = (now: number) => ({
  start: now - (now % DAY_MS),
  pushes: 0,
  changes: 0,
  bad: 0,
})

export class Machine extends DurableObject<Env> {
  #read(now: number): State | null {
    const state = this.ctx.storage.kv.get<State>("state")
    if (state === undefined) return null
    if (now - state.day.start >= DAY_MS) state.day = today(now)
    if (now - state.minute.start >= MINUTE_MS) {
      state.minute = { start: now, pushes: 0 }
    }
    return state
  }

  #write(state: State): void {
    this.ctx.storage.kv.put("state", state)
  }

  #isCopy({ id }: Call): boolean {
    const found = this.ctx.storage.sql.exec(
      "SELECT 1 FROM calls WHERE id = ?",
      id,
    )
    return found.toArray().length > 0
  }

  /** Keeps the id for as long as a copy of the request has a good time. */
  #use({ id, time }: Call, now: number): void {
    const { sql } = this.ctx.storage
    sql.exec("DELETE FROM calls WHERE until < ?", now)
    sql.exec("INSERT INTO calls VALUES (?, ?)", id, time + RELAY_CLOCK_MS)
  }

  /**
   * Takes the whole list of tokens. A new machine needs `mayMake`: the Worker
   * asks its switch and its limit first.
   */
  async sync(
    call: Call,
    tokens: Record<string, RelayToken>,
    mayMake: boolean,
  ): Promise<RelayRefusal | null> {
    const now = Date.now()
    const old = this.#read(now)
    if (old === null && !mayMake) {
      return refuse("machine", "The relay does not know this machine.")
    }
    if (old === null) {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, until INTEGER) WITHOUT ROWID",
      )
    }
    if (this.#isCopy(call)) {
      return refuse("copy", "The relay did this request before.")
    }
    const state: State = old ?? {
      tokens: {},
      seen: now,
      minute: { start: now, pushes: 0 },
      day: today(now),
    }
    const slots = new Set([
      ...Object.keys(state.tokens),
      ...Object.keys(tokens),
    ])
    for (const slot of slots) {
      const [had, has] = [state.tokens[slot], tokens[slot]]
      if (had?.environment !== has?.environment) state.day.changes += 1
    }
    if (state.day.changes > CHANGES_A_DAY) {
      return refuse(
        "changes",
        "This machine changed its phones too often today.",
        state.day.start + DAY_MS,
      )
    }
    this.#use(call, now)
    this.#write({ ...state, tokens, seen: now })
    await this.ctx.storage.setAlarm(now + UNUSED_MS)
    return null
  }

  /** The token for one push, when the limits of the machine allow it. */
  admit(call: Call, slot: string): RelayRefusal | RelayToken {
    const now = Date.now()
    const state = this.#read(now)
    if (state === null) {
      return refuse("machine", "The relay does not know this machine.")
    }
    if (this.#isCopy(call)) {
      return refuse("copy", "The relay did this request before.")
    }
    const token = state.tokens[slot]
    if (token === undefined) {
      return refuse("token", "The relay does not know this phone.")
    }
    const tomorrow = state.day.start + DAY_MS
    if (state.day.bad >= BAD_TOKENS_A_DAY) {
      return refuse(
        "bad-tokens",
        "Apple refused too many phones of this machine today.",
        tomorrow,
      )
    }
    if (state.day.pushes >= PUSHES_A_DAY) {
      return refuse("day", "This machine sent too many alerts today.", tomorrow)
    }
    if (state.minute.pushes >= PUSHES_A_MINUTE) {
      return refuse(
        "minute",
        "This machine sent too many alerts in a minute.",
        state.minute.start + MINUTE_MS,
      )
    }
    state.day.pushes += 1
    state.minute.pushes += 1
    this.#use(call, now)
    this.#write({ ...state, seen: now })
    return token
  }

  /** Apple takes this token no more. `wasGood` is false when it never did. */
  drop(slot: string, wasGood: boolean): void {
    const state = this.#read(Date.now())
    if (state?.tokens[slot] === undefined) return
    delete state.tokens[slot]
    if (!wasGood) state.day.bad += 1
    this.#write(state)
  }

  /** The runner turned the relay off. Only the ids stay, for some minutes. */
  async remove(call: Call): Promise<RelayRefusal | null> {
    const now = Date.now()
    if (this.#read(now) === null) return null
    if (this.#isCopy(call)) {
      return refuse("copy", "The relay did this request before.")
    }
    this.#use(call, now)
    this.ctx.storage.kv.delete("state")
    await this.ctx.storage.setAlarm(now + 2 * RELAY_CLOCK_MS)
    return null
  }

  override async alarm(): Promise<void> {
    const now = Date.now()
    const state = this.#read(now)
    if (state !== null && now - state.seen < UNUSED_MS) {
      await this.ctx.storage.setAlarm(state.seen + UNUSED_MS)
      return
    }
    await this.ctx.storage.deleteAll()
  }
}
