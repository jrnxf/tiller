// How new the reads of the automations are. A runner counts the changes of its
// automations. Each answer of `/v1/automations` names the count from before its
// read, and `live` names the count at the start of the stream. So the app knows
// whether a read from before the stream missed a change, with no second read.
import {
  AUTOMATIONS_VERSION_HEADER,
  isAutomationsVersionFrom,
} from "@jrnxf/tiller/chat/protocol"

export type AutomationReads = ReturnType<typeof automationReads>

/** The reads of one machine. */
export function automationReads() {
  /** The version of the last answer of each path. Null: it named none. */
  const held = new Map<string, string | null>()
  /** The last read of each path that has no answer yet. It never rejects. */
  const open = new Map<string, Promise<void>>()

  const isFrom = (version: string) =>
    [...held.values()].every(
      (one) => one !== null && isAutomationsVersionFrom(one, version),
    )

  return {
    /** Follows a read, and gives its answer. */
    follow(path: string, answer: Promise<Response>): Promise<Response> {
      held.delete(path)
      const done = answer.then(
        ({ headers }) => headers.get(AUTOMATIONS_VERSION_HEADER),
        () => null,
      )
      const mark = done.then((version) => {
        // A later read of the same path took its place.
        if (open.get(path) !== mark) return
        open.delete(path)
        held.set(path, version)
      })
      open.set(path, mark)
      return answer
    },
    /** Each read holds the changes up to a version. It waits for open reads. */
    async hold(version: string | null): Promise<boolean> {
      if (version === null || !isFrom(version)) return false
      await Promise.all(open.values())
      return isFrom(version)
    },
    /** Each read starts again, so the answers of before do not count. */
    forget() {
      held.clear()
    },
  }
}
