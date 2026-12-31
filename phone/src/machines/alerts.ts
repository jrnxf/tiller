// The alerts of each machine. A machine sends to Apple itself, so each one
// needs the token of this phone, and the key that closes the text of an alert.
// It starts a Live Activity through Apple too, with a token of its own.
//
// The app tells each machine again at each start, because Apple can give this
// phone another token, and when a switch, the permission or the token changes.
// A machine that is off hears it later.
import { pushStateSchema } from "@jrnxf/tiller/chat/protocol"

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
}

const AGAIN_MS = 30_000

export function createAlerts({
  machines,
  phone,
  live,
  againMs = AGAIN_MS,
}: {
  machines: Machines
  phone: PhoneAlerts
  live: PhoneLive
  againMs?: number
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
      return isOn(machine) ? JSON.stringify({ ...address, token }) : ""
    },
    async heard(_machine, body) {
      if (body === "") await live.check()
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

  async function read(from: () => Promise<Permission>) {
    const permission = await from().catch(() => null)
    if (permission === null) return
    if (permission !== state.permission) set({ permission })
    // The owner can add the key of Apple on the machine at any time.
    for (const machine of machines.open()) {
      if (state.trouble.has(machine.runner)) push.forget(machine)
    }
    matchAll()
  }

  function check() {
    void read(phone.permission)
  }
  machines.subscribe(changed)

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
    async ask() {
      const now = await phone.permission().catch(() => null)
      if (now === "ask") await read(phone.request)
    },
  }
}
