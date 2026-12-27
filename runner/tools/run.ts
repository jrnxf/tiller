// The tools of a turn that an automation started: `run.note` (automations
// spec 5.8, `./note.ts`) and `run.quiet` (5.7). No other turn lists them.

import { QUIET_REASON_MAX } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { runNote } from "./note"
import { defineTool, fail, ok, type ThreadTool } from "./tool"

const quiet = defineTool({
  name: "quiet",
  description:
    "Call this when this run of the automation found nothing to report. The owner then gets no alert, and the history shows your reason. If the next run needs a note, call note first. Call this last, and then stop. Do not call it when you found something new, changed something, or could not do the work.",
  input: z.strictObject({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(QUIET_REASON_MAX)
      .describe(
        `Why there is nothing to report, in one short sentence of at most ${QUIET_REASON_MAX} characters.`,
      ),
  }),
  // It writes only in the log of its own run, so each mode has it.
  changes: false,
  serves: (automation) => automation.quiet === true,
  async handler({ reason }, { caller, runner }) {
    if (caller.automation === null) return fail("No automation runs here.")
    const written = await runner.quiet(caller.thread, caller.turn, {
      type: "automation.quiet",
      automation: caller.automation.automation,
      reason,
    })
    return written
      ? ok("Noted. Stop now, with no more work.")
      : fail("The calling turn ended.")
  },
})

export const runTools: readonly ThreadTool[] = [runNote, quiet]
