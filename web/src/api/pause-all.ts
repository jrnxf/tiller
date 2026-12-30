// "Pause all automations" of the palette (automations spec 5.15), as plain
// calls. It pauses what runs an agent. A reminder runs none and has no cap,
// and a silent stop of one would lose what the owner asked to hear, so each
// reminder goes on. One pause that fails stops no other one.
import type { Automation } from "@jrnxf/tiller/chat/protocol"

export type BulkResult = {
  done: Automation[]
  failed: { automation: Automation; message: string }[]
}

/** Does one act to each automation, and says which ones it reached. */
export async function actOnEach(
  automations: readonly Automation[],
  act: (id: string) => Promise<void>,
): Promise<BulkResult> {
  const result: BulkResult = { done: [], failed: [] }
  await Promise.all(
    automations.map(async (automation) => {
      try {
        await act(automation.id)
        result.done.push(automation)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        result.failed.push({ automation, message })
      }
    }),
  )
  return result
}

/** What "Pause all automations" pauses: each active one that runs an agent. */
export const pausable = (automations: readonly Automation[]): Automation[] =>
  automations.filter(({ kind, state }) => kind === "run" && state === "active")

const count = (number: number) =>
  `${number} ${number === 1 ? "automation" : "automations"}`

/** "“Standup” did not pause: The machine did not answer. Try again." */
export function failedWords(
  { failed }: BulkResult,
  verb: "pause" | "resume",
): string {
  const [first] = failed
  if (first === undefined) return ""
  const who =
    failed.length === 1
      ? `“${first.automation.name}”`
      : `“${first.automation.name}” and ${failed.length - 1} more`
  return `${who} did not ${verb}: ${first.message}`
}

/** What the toast says after the pauses. */
export function pausedWords(result: BulkResult): {
  title: string
  description: string
} {
  const { done, failed } = result
  if (failed.length === 0) {
    return {
      title: `Paused ${count(done.length)}`,
      description: "Reminders still come. A run that works now goes on.",
    }
  }
  return {
    title:
      done.length === 0
        ? "Nothing was paused"
        : `Paused ${done.length} of ${count(done.length + failed.length)}`,
    description: failedWords(result, "pause"),
  }
}
