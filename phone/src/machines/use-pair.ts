import { useRouter } from "expo-router"
import { useEffect, useRef, useState } from "react"

import { haptic } from "../ui/haptics"
import { alerts, pairing } from "./index"

import type { PairProblem, PairTarget } from "./pairing"

export type PairStep =
  | { is: "ready" }
  | { is: "busy"; host: string }
  | { is: "failed"; problem: PairProblem }

/**
 * Pairs with the machine of a link, and then goes to Home. `pairing` sends
 * each code one time, whatever a screen does. The screen stays when `hasNext`
 * says that another link waits for the owner.
 */
export function usePair(hasNext: () => boolean = () => false) {
  const router = useRouter()
  const [step, setStep] = useState<PairStep>({ is: "ready" })
  // The owner can close the screen during a pairing. It goes on, but its end
  // does not take the owner away from another screen.
  const isHere = useRef(false)
  useEffect(() => {
    isHere.current = true
    return () => {
      isHere.current = false
    }
  }, [])
  return {
    step,
    reset: () => setStep({ is: "ready" }),
    async pair(target: PairTarget) {
      setStep({ is: "busy", host: new URL(target.origin).host })
      const answer = await pairing.pair(target)
      // iOS shows its question one time, and only here the owner knows why.
      if (answer.ok) void alerts.ask()
      if (!isHere.current) return
      if (answer.ok) {
        haptic("done")
        if (hasNext()) setStep({ is: "ready" })
        else router.dismissTo("/")
        return
      }
      haptic("failed")
      setStep({ is: "failed", problem: answer.problem })
    },
  }
}
