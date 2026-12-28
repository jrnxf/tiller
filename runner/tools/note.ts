// The tool `run.note` (automations spec 5.8): the agent of a run leaves a
// note for the next run of the same automation, which can have no memory of
// this one. Only a turn that an automation started has it. The runner writes
// one `automation.note` entry, and the clock finds it in the log of the thread
// and gives it to the next run.

import { AUTOMATION_NOTE_MAX_BYTES } from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { defineTool, fail, ok } from "./tool"

const count = (bytes: number) => bytes.toLocaleString("en-US")

export const runNote = defineTool({
  name: "note",
  description: [
    "Leaves a note for the next run of this automation. That run may have no memory of this one, so the note lets it report only what changed.",
    "Write pointers, such as the number of a pull request, a commit or a date, and what you reported. Do not copy output into it. Write no secret.",
    `It replaces the note of the runs before, so write again what still holds. It has at most ${count(AUTOMATION_NOTE_MAX_BYTES)} bytes.`,
  ].join(" "),
  // Strict, as the tools of `./automations`: zod drops an unknown field with
  // no word, and the agent then counts on a note that lacks it.
  input: z.strictObject({ text: z.string().describe("The whole note.") }),
  // It changes nothing of the owner, so a run in each mode can leave one.
  changes: false,
  async handler({ text }, { caller, runner, signal }) {
    const { thread, turn, automation } = caller
    if (automation === null) {
      return fail("No automation started this turn, so it has no next run.")
    }
    if (text.trim() === "") return fail("The note is empty. Nothing changed.")
    const bytes = Buffer.byteLength(text)
    if (bytes > AUTOMATION_NOTE_MAX_BYTES) {
      return fail(
        `The note has ${count(bytes)} bytes, and the limit is ${count(AUTOMATION_NOTE_MAX_BYTES)} bytes. Nothing was saved. Make it shorter and call note again.`,
      )
    }
    const written =
      !signal.aborted &&
      (await runner.note(thread, turn, {
        type: "automation.note",
        automation: automation.automation,
        text,
      }))
    return written
      ? ok({ saved: true, bytes })
      : fail("The run ended before this call, so the note was not saved.")
  },
})
