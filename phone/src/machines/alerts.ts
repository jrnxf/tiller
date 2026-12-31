// The alerts of each machine. A machine sends to Apple itself, so each one
// needs the token of this phone, and the key that closes the text of an alert.
//
// The app tells each machine again at each start, because Apple can give this
// phone another token, and when a switch, the permission or the token changes.
// A machine that is off hears it later.
import { pushStateSchema } from "@jrnxf/tiller/chat/protocol"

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

const ANSWER_MS = 10_000
const AGAIN_MS = 30_000

export function createAlerts({
  machines,
  phone,
  againMs = AGAIN_MS,
}: {
  machines: Machines
  phone: PhoneAlerts
  againMs?: number
}): Alerts {
  let state: AlertsState = { permission: null, trouble: new Map() }
  const listeners = new Set<() => void>()
  /** What each machine took in this run. A new pairing is another machine. */
  const told = new WeakMap<OpenMachine, string>()
  const busy = new WeakSet<OpenMachine>()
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

  /** The body for a machine, or "" for no alerts. */
  async function wanted({ runner }: OpenMachine): Promise<string> {
    const isOn = () =>
      state.permission === "on" &&
      machines.all().some((one) => one.runner === runner && one.alerts)
    if (!isOn()) return ""
    const address = await phone.address()
    // The owner can turn the switch while Apple answers.
    if (!isOn()) return ""
    const key = machines.alertKey(runner)
    if (key === null) throw new Error("The Keychain is closed.")
    return JSON.stringify({ kind: "apple", ...address, key })
  }

  async function tell(machine: OpenMachine, body: string) {
    // With no answer, nobody knows whether the machine took it.
    told.delete(machine)
    const response = await machine.fetch(`${machine.url}/v1/push`, {
      method: body === "" ? "DELETE" : "PUT",
      headers: { "content-type": "application/json" },
      ...(body === "" ? {} : { body }),
      signal: AbortSignal.timeout(ANSWER_MS),
    })
    if (response.status >= 500) throw new Error(`${response.status}`)
    told.set(machine, body)
    const said = pushStateSchema.safeParse(
      response.ok ? await response.json().catch(() => null) : null,
    )
    if (body === "") setTrouble(machine.runner, null)
    else if (!said.success) setTrouble(machine.runner, "refused")
    else {
      setTrouble(
        machine.runner,
        said.data.apple?.ready === false ? "no-key" : null,
      )
    }
  }

  async function match(machine: OpenMachine) {
    if (busy.has(machine)) return
    busy.add(machine)
    try {
      // A switch can turn while the machine answers, so it looks again.
      while (machines.open().includes(machine)) {
        const body = await wanted(machine)
        if (told.get(machine) === body) return
        await tell(machine, body)
      }
    } catch {
      again()
    } finally {
      busy.delete(machine)
    }
  }

  /** Before the permission is here, nobody knows what a machine must hear. */
  function matchAll() {
    if (state.permission === null) return
    for (const machine of machines.open()) void match(machine)
  }

  async function read(from: () => Promise<Permission>) {
    const permission = await from().catch(() => null)
    if (permission === null) return
    if (permission !== state.permission) set({ permission })
    // The owner can add the key of Apple on the machine at any time.
    for (const machine of machines.open()) {
      if (state.trouble.has(machine.runner)) told.delete(machine)
    }
    matchAll()
  }

  function check() {
    void read(phone.permission)
  }
  machines.subscribe(matchAll)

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
