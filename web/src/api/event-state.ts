// How the poll of GitHub goes, in words (event triggers spec 5.11 and 5.14):
// the line above the history of the detail view, and the Checks line of a
// receipt. `components/automations/github-state.tsx` draws both, so each
// state has its sentence once.
import { atStart } from "./automation-view"
import { ageWords, isEvent, triggerOf, type ShownFields } from "./receipt-view"

const MINUTE = 60_000

/** The name of a Mac inside a sentence. The page has it for a start too. */
const inside = (runner: string) =>
  runner.replace(/^Another Mac$/, "another Mac")

/** "40s", then the largest unit: "4m", "3h". */
const readAge = (ms: number): string =>
  ms < MINUTE ? `${Math.max(1, Math.floor(ms / 1000))}s` : ageWords(ms)

/** The states that make the reads slower or not whole. Events still come. */
const READS_ON: ReadonlySet<string> = new Set([
  "github_limited",
  "repository_partial",
])

/**
 * What is wrong with the GitHub events, or null for nothing. A code span is
 * in backticks. `now` is the time of the hub.
 */
export function troubleWords(
  fields: ShownFields,
  runner: string,
  now: number,
): string | null {
  const { eventTrouble: trouble, eventReadAt: readAt } = fields
  if (trouble === undefined || trouble === null || !isEvent(fields)) return null
  const mac = inside(runner)
  switch (trouble) {
    case "runner_too_old":
      return `Update tiller on ${mac} to use GitHub events.`
    case "github_signed_out":
      return `Sign in to GitHub with \`gh auth login\` on ${mac}.`
    case "github_missing":
      return `Install \`gh\` on ${mac}, and sign in with \`gh auth login\`.`
    case "repository_no_access": {
      const trigger = triggerOf(fields)
      const repository =
        trigger?.kind === "event"
          ? trigger.filter.repository
          : "the repository of the event"
      return `The GitHub sign-in of ${mac} cannot read ${repository}.`
    }
    case "runner_offline": {
      const offline = `${atStart(mac)} is offline.`
      return readAt === undefined || readAt === null
        ? offline
        : `${offline} GitHub was read ${readAge(now - readAt)} ago.`
    }
    case "github_limited":
      return "GitHub is read every 5m: the limit of the sign-in is near."
    case "repository_partial":
      return "Only the 50 pull requests that changed last are read."
    default:
      return "Something is wrong with the GitHub events. Update this app to see what."
  }
}

/**
 * The line above the history, or null for none. A read is never late here:
 * the time is that of the last report, which can be 5m old.
 */
export function readWords(
  fields: ShownFields & { deletedAt?: number | null },
  runner: string,
  now: number,
): string | null {
  if (!isEvent(fields) || typeof fields.deletedAt === "number") return null
  const trouble = troubleWords(fields, runner, now)
  if (trouble !== null) return trouble
  if (fields.state !== "active") return "GitHub is not read while it is paused."
  const { eventReadAt: readAt } = fields
  // An older service does not say.
  if (readAt === undefined) return null
  return readAt === null
    ? `${atStart(inside(runner))} did not read GitHub yet.`
    : `GitHub read ${readAge(now - readAt)} ago on ${inside(runner)}`
}

/** "Every 60s on This Mac" */
export function paceWords(
  { eventTrouble }: ShownFields,
  runner: string,
): string {
  const pace = eventTrouble === "github_limited" ? "5m" : "60s"
  return `Every ${pace} on ${inside(runner)}`
}

/** "Waits while this Mac sleeps" */
export const sleepWords = (runner: string): string =>
  `Waits while ${runner === "This Mac" ? "this Mac" : inside(runner)} sleeps`

/** The Checks line of a receipt, and the smaller line under it. */
export function checksOf(
  fields: ShownFields,
  runner: string,
  /** The words of `troubleWords`. */
  trouble: string | null,
): { main: string; sub: string | null } {
  if (fields.state !== "active") {
    return { main: "None while paused", sub: trouble }
  }
  if (trouble !== null && !READS_ON.has(fields.eventTrouble ?? "")) {
    return { main: trouble, sub: null }
  }
  return {
    main: paceWords(fields, runner),
    sub: trouble ?? sleepWords(runner),
  }
}
