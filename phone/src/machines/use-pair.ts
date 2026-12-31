import { useRouter } from "expo-router"
import { useState } from "react"

import { haptic } from "../ui/haptics"
import { pairing } from "./index"

import type { PairProblem, PairTarget } from "./pairing"

export type PairStep =
  | { is: "ready" }
  | { is: "busy"; host: string }
  | { is: "failed"; problem: PairProblem }

/**
 * Pairs with the machine of a link, and then goes to Machines. `pairing` sends
 * each code one time, whatever a screen does.
 */
export function usePair() {
  const router = useRouter()
  const [step, setStep] = useState<PairStep>({ is: "ready" })
  return {
    step,
    reset: () => setStep({ is: "ready" }),
    async pair(target: PairTarget) {
      setStep({ is: "busy", host: new URL(target.origin).host })
      const answer = await pairing.pair(target)
      if (answer.ok) {
        haptic("done")
        router.dismissTo("/")
        return
      }
      haptic("failed")
      setStep({ is: "failed", problem: answer.problem })
    },
  }
}
