// The notice that a parent thread gets when a child ends a turn (tools for
// threads spec 5.6). The runner writes it as a message to the agent of the
// parent, and the app cuts the words of the runner off it to show what the
// child said. Both are here, so a change of the words cannot miss one.
import type { ResultEvent } from "./events"

// The title is a JSON string, so a title that holds the words of a notice
// does not end it early.
const HEAD =
  /^Child thread ("(?:[^"\\]|\\.)*") (finished|was stopped|ended with no success \([^)]*\)): /

/** How the turn of the child ended. A stop is no failure. */
export type ChildEnd = "finished" | "stopped" | "failed"

export function childNoticeText(
  title: string,
  result: Pick<ResultEvent, "status" | "subtype">,
  text: string,
  /** A cancel ended the turn: a stop, or "Send now". */
  stopped = false,
): string {
  const name = JSON.stringify(title)
  if (stopped) return `Child thread ${name} was stopped: ${text}`
  return result.status === "success"
    ? `Child thread ${name} finished: ${text}`
    : `Child thread ${name} ended with no success (${result.subtype}): ${text}`
}

/**
 * What the child said, from the text of a notice. Null for a text that the
 * runner did not write at the end of a child turn, such as a message that an
 * agent sent with `thread.send`.
 */
export function parseChildNotice(
  text: string,
): { title: string; text: string; end: ChildEnd } | null {
  const [head, title, end] = HEAD.exec(text) ?? []
  if (head === undefined || title === undefined) return null
  try {
    return {
      title: String(JSON.parse(title)),
      text: text.slice(head.length),
      end:
        end === "finished"
          ? "finished"
          : end === "was stopped"
            ? "stopped"
            : "failed",
    }
  } catch {
    return null
  }
}
