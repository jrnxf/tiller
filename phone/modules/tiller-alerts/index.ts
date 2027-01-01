import { type NativeModule, requireNativeModule } from "expo"

/** What happens to an answer that an alert sends (`ios/AnswerSubscriber.swift`). */
export type AlertAnswer = {
  runner: string
  thread: string
  approval: string
  answer: "approve" | "deny"
  state: "sending" | "sent" | "failed"
}

type AlertEvents = { onAnswer: (answer: AlertAnswer) => void }

declare class TillerAlerts extends NativeModule<AlertEvents> {}

export default requireNativeModule<TillerAlerts>("TillerAlerts")
