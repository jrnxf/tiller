import type { Entry } from "@jrnxf/tiller/chat/protocol"

// What a browser test says to its Mac (./mac.ts), and what it reads of it. It
// is apart from the Mac: the runner is Bun code, and the DOM types of the
// browser tests do not fit it.
import type { FakeDriver, FakeStep } from "@/runner/drivers/fake"

export type MacOptions = {
  /** The hub that the Mac pairs with. */
  hub: { url: string; databaseUrl: string }
  name: string
  /**
   * The steps of each turn, from the text of its message. A turn that no stop
   * ends passes.
   */
  script: (text: string) => FakeStep[]
}

export type Mac = {
  /** Starts a thread on the Mac itself, with no folder. Gives its id. */
  start(text: string): Promise<string>
  /** The log of a thread, as the Mac holds it. */
  log(thread: string): Entry[]
  /** The driver of the thread that started last. */
  driver(): FakeDriver
  stop(): Promise<void>
}

/** The text step number `step`, whole. */
export function textStep(step: number, text: string): FakeStep[] {
  return [
    { kind: "event", event: { type: "step.start", step, kind: "text" } },
    {
      kind: "event",
      event: {
        type: "step.end",
        step,
        kind: "text",
        status: "done",
        durationMs: 1,
        text,
      },
    },
  ]
}
