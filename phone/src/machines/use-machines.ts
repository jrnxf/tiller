import { useEffect, useState, useSyncExternalStore } from "react"

import { alerts, machines, threads } from "./index"
import { machineState, stateWords, type MachineState } from "./words"

import type { MachineFacts } from "./store"

export const useMachines = (): readonly MachineFacts[] =>
  useSyncExternalStore(machines.subscribe, machines.all)

export const useAlertsState = () =>
  useSyncExternalStore(alerts.subscribe, alerts.state)

export type MachineView = MachineFacts & { state: MachineState; words: string }

const TICK_MS = 15_000

/** Each machine with the state of its connection. */
export function useMachineViews(): MachineView[] {
  const facts = useMachines()
  const lists = useSyncExternalStore(threads.subscribe, threads.snapshot)
  const now = useNow()
  return facts.map((machine) => {
    const source = lists.find(({ key }) => key === machine.key)?.source
    const state = machineState(machine, source)
    return {
      ...machine,
      state,
      words: stateWords(
        state,
        threads.of(machine.key)?.heardAt(machine.key) ?? null,
        now,
      ),
    }
  })
}

/** The time, for an age that a screen shows. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}
