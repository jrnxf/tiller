// When the runner of a machine that the app added over SSH becomes a service
// (no server spec 5.8). The app starts it as a plain process, and a reboot
// ends that process with nothing to start it again. That is fine for a thread:
// the owner connects, and the turn goes on. It is not fine for an automation.
//
// So the runner itself installs the service, at its first active automation,
// with no app connected. It enables the unit at once, so a reboot from then on
// starts it. The plain process hands over to the service only when it is idle:
// the restart cuts no turn, no background task and no open terminal.
import type { AddedUnit } from "../systemd/added"

/**
 * What a reboot does to the automations of this machine. `starts`: the
 * service starts the runner again. `stops`: nothing starts it before the next
 * connect. Null: there is no active automation, so nothing to say.
 */
export type AtReboot = "starts" | "stops" | null

export type AddedServiceOptions = {
  /** Null: this system has no user service that starts at boot, as macOS. */
  unit: AddedUnit | null
  /** Whether our unit started this runner. */
  inService: boolean
  /** Whether an automation or a reminder of this runner waits for its time. */
  active(): Promise<boolean>
  /** Calls the listener after each change of an automation. */
  onChange(listener: () => void): () => void
  /** Whether a restart now would cut something. */
  busy(): boolean
  /**
   * The names of the variables of this process that the service would not have
   * (`env.ts`). With one, the runner makes no service.
   */
  lost(unit: AddedUnit): Promise<string[]>
  /** Gets each new state, with the names of `lost` that caused it. */
  tell(state: AtReboot, lost: readonly string[]): void
  /** Stops this process and starts the service (`handOverTo`). */
  handOver(): void
  log?(line: string): void
  /** How often a runner that waits for the handover looks again. */
  idleMs?: number
}

const IDLE_MS = 5_000

/**
 * The last step of the handover, after the clean stop of this process.
 * `cancelled`: a signal came during that stop, so the owner or the app wants
 * no runner. When systemd does not take the start, a plain runner goes on, but
 * only while our unit is there: a remove during the handover took it away, and
 * the binary with it.
 */
export async function handOverTo(
  unit: Pick<AddedUnit, "queueStart" | "whose">,
  cancelled: () => boolean,
  startPlain: () => void,
) {
  if (cancelled() || (await unit.queueStart())) return
  if ((await unit.whose()) === "ours" && !cancelled()) startPlain()
}

export type AddedService = {
  /** Settles after the first check. It never rejects. */
  readonly ready: Promise<void>
  stop(): void
}

export function startAddedService(options: AddedServiceOptions): AddedService {
  const { unit, inService } = options
  const log = options.log ?? ((line: string) => console.log(line))
  let state: AtReboot = null
  /** A failed install does not run again at each change of an automation. */
  let tried = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  let lost: readonly string[] = []

  function set(next: AtReboot, names: readonly string[] = []) {
    if (stopped || (next === state && names.join() === lost.join())) return
    state = next
    lost = names
    options.tell(next, names)
  }

  function waitForIdle() {
    if (stopped || timer !== null || unit === null) return
    timer = setTimeout(() => {
      timer = null
      void handOverWhenIdle(unit)
    }, options.idleMs ?? IDLE_MS)
    timer.unref()
  }

  async function handOverWhenIdle(from: AddedUnit) {
    if (options.busy()) return waitForIdle()
    // The app can remove the service, or the owner can turn it off, while the
    // runner waits. Then this process goes on.
    const holds = (await from.whose()) === "ours" && (await from.startsAtBoot())
    if (stopped) return
    if (!holds) return set("stops")
    // A turn can start during the read of the unit.
    if (options.busy()) return waitForIdle()
    log("The service of the runner takes over from this process.")
    options.handOver()
  }

  async function check() {
    if (stopped) return
    // Linger can be off since the install. Then the runner turns it on again.
    if (inService) await unit?.managerEnv()
    if (inService) return set((await unit?.startsAtBoot()) ? "starts" : "stops")
    if (state === "starts") return
    const whose = (await unit?.whose()) ?? "none"
    // A unit of ours with a plain runner: systemd did not start it at the
    // connect. The runner tries again, also with no active automation.
    if (whose !== "ours" && !(await options.active())) {
      tried = false
      return set(null)
    }
    if (tried || stopped) return
    tried = true
    if (unit === null) return set("stops")
    // The owner installed a service with the command. It stays as it is.
    if (whose === "owner")
      return set((await unit.startsAtBoot()) ? "starts" : "stops")
    const names = await options.lost(unit)
    if (names.length > 0) {
      // The owner can add the variable to the login shell, so the next change
      // of an automation tries again.
      tried = false
      log(
        `The runner makes no service, because the service would not have ${names.join(", ")}.`,
      )
      // An enabled unit would start a runner without it at the next boot.
      if (whose === "ours") await unit.remove()
      return set("stops", names)
    }
    if (!(await unit.install())) {
      log(
        "This machine starts no service of this user at boot, so its automations stop at a reboot.",
      )
      return set("stops")
    }
    log("The runner is a service now, so it starts again after a reboot.")
    set("starts")
    waitForIdle()
  }

  /** One check at a time: a change during a check asks for one more. */
  let checks = Promise.resolve()
  let queued = false
  function ask(): Promise<void> {
    if (queued) return checks
    queued = true
    checks = checks
      .then(() => {
        queued = false
        return check()
      })
      .catch((error: unknown) => {
        log(
          `The service of the runner could not be set up: ${error instanceof Error ? error.message : String(error)}`,
        )
        set("stops")
      })
    return checks
  }

  const unlisten = inService ? null : options.onChange(() => void ask())
  return {
    ready: ask(),
    stop() {
      stopped = true
      unlisten?.()
      if (timer !== null) clearTimeout(timer)
    },
  }
}
