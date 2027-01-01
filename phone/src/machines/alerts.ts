// The alerts of each machine. A machine sends to Apple itself, so each one
// needs the token of this phone, and the key that closes the text of an alert.
// It starts a Live Activity through Apple too, with a token of its own.
//
// The app tells each machine again at each start, because Apple can give this
// phone another token, and when a switch, the permission or the token changes.
// A machine that is off hears it later.
import { pushStateSchema } from "@jrnxf/tiller/chat/protocol"

import { activityFate, type ActivityTrace } from "./lost-activity"
import { createTeller } from "./tell"

import type { ApplePushSubscribe } from "@jrnxf/tiller/chat/protocol"

import type { Machines, OpenMachine } from "./store"

/** Ask: iOS did not ask the owner yet. Off: the owner said no. */
export type Permission = "ask" | "on" | "off"

/** What this phone says of itself (`./phone-alerts.ts`). */
export type PhoneAlerts = {
  permission(): Promise<Permission>
  /** Shows the question of iOS. */
  request(): Promise<Permission>
  /** It rejects when Apple gives no token now. */
  address(): Promise<
    Pick<ApplePushSubscribe, "token" | "environment" | "topic">
  >
}

/** The Live Activities of this phone (`modules/tiller-live`). */
export type PhoneLive = {
  /**
   * The token that lets a machine start one. `isOn` is false when the owner
   * turned Live Activities off in Settings.
   */
  start(): Promise<{ isOn: boolean; token: string | null }>
  /** Ends each activity that its machine does not hold open. */
  check(): Promise<void>
  /** What this phone knows of an activity. It rejects before the first unlock. */
  trace(runner: string, activity: string): Promise<ActivityTrace>
  /** Nothing but a swipe explains why this activity is not here. */
  noteSwiped(activity: string): Promise<void>
  /** The machine heard that its activity is lost. */
  noteLost(runner: string): Promise<void>
}

/** Why a machine with its switch on sends no alert. */
export type AlertsTrouble = "no-key" | "refused"

export type AlertsState = {
  /** Null until iOS gave it. */
  permission: Permission | null
  trouble: ReadonlyMap<string, AlertsTrouble>
}

export type Alerts = {
  /** The value is stable. */
  state(): AlertsState
  subscribe(listener: () => void): () => void
  /** Reads the permission, and tells each machine what it does not know. */
  check(): void
  /** Shows the question of iOS when it did not ask yet. */
  ask(): Promise<void>
  /**
   * The same, for a new install: iOS forgot the answer of the owner, and the
   * Keychain kept the pairing with its alerts on. No pairing comes that asks.
   */
  askAgain(): Promise<void>
}

const AGAIN_MS = 30_000

/**
 * How long a start that Apple has can take to this phone. Apple gives no number,
 * so this is a guess on the short side. Too short costs one start more: the late
 * activity is not the open one, so the app ends it. Too long costs the new
 * activity itself, when the owner closes the app before the time is over.
 */
const ON_ITS_WAY_MS = 10_000

export function createAlerts({
  machines,
  phone,
  live,
  againMs = AGAIN_MS,
  onItsWayMs = ON_ITS_WAY_MS,
}: {
  machines: Machines
  phone: PhoneAlerts
  live: PhoneLive
  againMs?: number
  onItsWayMs?: number
}): Alerts {
  let state: AlertsState = { permission: null, trouble: new Map() }
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function set(next: Partial<AlertsState>) {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }

  function setTrouble(runner: string, why: AlertsTrouble | null) {
    if ((state.trouble.get(runner) ?? null) === why) return
    const trouble = new Map(state.trouble)
    if (why === null) trouble.delete(runner)
    else trouble.set(runner, why)
    set({ trouble })
  }

  const again = () => {
    clearTimeout(timer)
    timer = setTimeout(check, againMs)
  }

  const isOn = ({ runner }: OpenMachine) =>
    state.permission === "on" &&
    machines.all().some((one) => one.runner === runner && one.alerts)

  const push = createTeller({
    machines,
    path: "/v1/push",
    async wanted(machine) {
      if (!isOn(machine)) return ""
      const address = await phone.address()
      // The owner can turn the switch while Apple answers.
      if (!isOn(machine)) return ""
      const key = machines.alertKey(machine.runner)
      if (key === null) throw new Error("The Keychain is closed.")
      return JSON.stringify({ kind: "apple", ...address, key })
    },
    async heard({ runner }, body, answer) {
      const said = pushStateSchema.safeParse(
        answer.ok ? await answer.json().catch(() => null) : null,
      )
      if (body === "") setTrouble(runner, null)
      else if (!said.success) setTrouble(runner, "refused")
      else {
        setTrouble(runner, said.data.apple?.ready === false ? "no-key" : null)
      }
    },
    failed: again,
  })

  /** The activity of each machine that this phone lost, in this run of the app. */
  const lost = new WeakMap<OpenMachine, string>()

  /** The machine holds this activity open. Looks if this phone still has it. */
  async function look(machine: OpenMachine, activity: string) {
    const { runner } = machine
    const fateOf = async () => activityFate(await live.trace(runner, activity))
    if ((await fateOf()) === "here") return
    await new Promise((resolve) => setTimeout(resolve, onItsWayMs))
    const fate = await fateOf()
    // A later restart of the phone must not make a lost one of it.
    if (fate === "swiped") await live.noteSwiped(activity)
    if (fate !== "lost") return
    lost.set(machine, activity)
    start.tell()
  }

  // The switch of the alerts covers the Live Activity too.
  const start = createTeller({
    machines,
    path: "/v1/push/live",
    async wanted(machine) {
      if (!isOn(machine)) return ""
      const { isOn: isAllowed, token } = await live.start()
      if (!isAllowed) return ""
      // Apple gives it later, and then the app checks again.
      if (token === null) return null
      const address = await phone.address()
      if (!isOn(machine)) return ""
      return JSON.stringify({ ...address, token, lost: lost.get(machine) })
    },
    async heard(machine, body, answer) {
      if (body === "") return live.check()
      const said = pushStateSchema.safeParse(
        answer.ok ? await answer.json().catch(() => null) : null,
      )
      if (!said.success) return
      const open = said.data.live?.activity ?? null
      const gone = lost.get(machine)
      // A runner of before does not know the field, and still names it.
      if (gone !== undefined && gone === open) return
      if (gone !== undefined) await live.noteLost(machine.runner)
      // It waits, and the switch must reach the machine in that time.
      if (open !== null) void look(machine, open).catch(() => undefined)
    },
    failed: again,
  })

  /** Before the permission is here, nobody knows what a machine must hear. */
  function matchAll() {
    if (state.permission === null) return
    push.tell()
    start.tell()
  }

  /** The machines that can hold an activity on this phone. */
  const holders = () =>
    machines.all().filter((one) => one.alerts && !one.signedOut)
  let held = holders().map((one) => one.runner)

  function changed() {
    const now = holders().map((one) => one.runner)
    // The machine can be off, so the phone ends the activity itself.
    if (held.some((runner) => !now.includes(runner))) {
      void live.check().catch(() => undefined)
    }
    held = now
    matchAll()
  }

  async function read(from: () => Promise<Permission | null>) {
    const permission = await from().catch(() => null)
    if (permission === null) return
    if (permission !== state.permission) set({ permission })
    // The owner can add the key of Apple on the machine at any time.
    for (const machine of machines.open()) {
      if (state.trouble.has(machine.runner)) push.forget(machine)
    }
    matchAll()
  }

  let question: Promise<Permission> | undefined

  /** One question for all: with two at once, iOS answers one of them too early. */
  function request() {
    question ??= phone.request().finally(() => (question = undefined))
    return question
  }

  function check() {
    void read(async () => {
      const now = await phone.permission()
      // The question comes at Home (`askAgain`). Until its answer, no machine
      // hears that this phone wants no alerts.
      return now === "ask" && holders().length > 0 ? null : now
    })
  }

  async function ask() {
    const now = await phone.permission().catch(() => null)
    if (now === "ask") await read(request)
  }
  machines.subscribe(changed)

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
    ask,
    async askAgain() {
      if (holders().length > 0) await ask()
    },
  }
}
