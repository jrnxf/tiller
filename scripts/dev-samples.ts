// What the scripted agent of `bun run dev` does (./dev.ts), and the threads
// and the automations that the page shows at its start. A message that holds a
// word of `cases` plays that case, also in a new thread, so each state of a
// thread is one message away.

import { textStep, type DoorRunner, type DoorScript } from "../e2e/support/door"
import { grantLabel } from "../runner/drivers/grant"
import { FIT_CHARACTERS } from "../shared/notify/approval-fit"

import type { AutomationCreate } from "@jrnxf/tiller/chat/protocol"

type Steps = DoorScript["start"]
type Case = NonNullable<DoorScript["messages"]>[number] & {
  /** What the case shows, for the list of the terminal. */
  shows: string
}

/** One call of a tool, from its start to its end. */
function tool(
  step: number,
  toolName: string,
  input: Record<string, string>,
  output: string,
  more: { diff?: string; failed?: boolean } = {},
): Steps {
  const toolUseId = `tool-${step}`
  const failed = more.failed ?? false
  return [
    {
      kind: "event",
      event: { type: "step.start", step, kind: "tool", toolName, toolUseId },
    },
    {
      kind: "event",
      event: { type: "tool.input", step, toolName, toolUseId, input },
    },
    {
      kind: "event",
      event: {
        type: "tool.result",
        step,
        toolUseId,
        isError: failed,
        output,
        ...(more.diff === undefined ? {} : { diff: more.diff }),
      },
    },
    {
      kind: "event",
      event: {
        type: "step.end",
        step,
        kind: "tool",
        status: failed ? "error" : "done",
        durationMs: 40,
      },
    },
  ]
}

/** An approval of one command, and the end of the turn after the answer. */
function approvalSteps(
  command: string,
  words: { question: string; effect: string },
): Steps {
  return [
    {
      kind: "approval",
      request: {
        step: null,
        toolUseId: "tool-1",
        toolName: "Bash",
        input: { command },
        reason: null,
        ...words,
        fields: [{ label: "Command", value: command }],
        body: null,
        calls: 1,
      },
    },
    ...textStep(1, "You answered, so the turn went on."),
  ]
}

const form = "/home/user/app/src/login-form.ts"

const formText = `const PASSWORD_MAX = 72

export function readPassword(typed: string) {
  return typed.slice(0, PASSWORD_MAX - 1)
}`

const formDiff = `@@ -1,5 +1,5 @@
 const PASSWORD_MAX = 72
 
 export function readPassword(typed: string) {
-  return typed.slice(0, PASSWORD_MAX - 1)
+  return typed.slice(0, PASSWORD_MAX)
 }`

const explanation = `The form reads the password in **one place**, \`readPassword\`.

1. The field gives the typed text.
2. \`readPassword\` cuts it at the limit.
3. The request sends the result.

| Part | File |
| --- | --- |
| The field | \`src/login-form.ts\` |
| The request | \`src/api.ts\` |

\`\`\`ts
const password = readPassword(field.value)
\`\`\``

/** The text step `step` as a model writes it: some words each 40ms. */
function written(step: number, text: string): Steps {
  const pieces = text.match(/\S+\s*/g) ?? []
  const groups = Array.from({ length: Math.ceil(pieces.length / 3) }, (_, at) =>
    pieces.slice(at * 3, at * 3 + 3).join(""),
  )
  const [start, ...end] = textStep(step, text)
  return [
    ...(start === undefined ? [] : [start]),
    ...groups.flatMap((words): Steps => [
      {
        kind: "live",
        delta: { type: "text.delta", step, text: words, stored: false },
      },
      { kind: "pause", ms: 40 },
    ]),
    ...end,
  ]
}

const story = Array.from(
  { length: 12 },
  (_, at) => `## Part ${at + 1}

The runner keeps each event in a **log**, and the view reads it from the start. A turn that runs adds to the end of the log, so \`seq\` goes up by one for each entry. The view folds the log into turns, and a turn into steps.

- The first step reads the file.
- The second step writes it.

\`\`\`ts
export const part${at + 1} = (log: readonly Entry[]) => log.filter(({ seq }) => seq > ${at * 10} && seq <= ${at * 10 + 10})
\`\`\``,
).join("\n\n")

const flow = `The login goes through three parts.

\`\`\`mermaid
flowchart LR
  Field --> Form --> Server
\`\`\`

The server gives the last word.`

const longCommand = `ssh build@198.51.100.7 'set -eu
cd /srv/app
git fetch origin main
git checkout --detach origin/main
bun install --frozen-lockfile
bun run build
systemctl --user restart app.service
systemctl --user status app.service --no-pager'`

const plan = `## Keep the whole password

1. Change \`readPassword\` in \`src/login-form.ts\` so it cuts at the limit.
2. Add a test with 72 characters.
3. Run the tests of the form.

The server takes 72 characters already, so it does not change.`

const formEdit = {
  file_path: form,
  old_string: "PASSWORD_MAX - 1",
  new_string: "PASSWORD_MAX",
}
const editSteps = tool(1, "Edit", formEdit, "The file was updated.", {
  diff: formDiff,
})

const cases: Case[] = [
  {
    has: "story",
    shows: "a long reply that the agent writes in front of you",
    steps: written(1, story),
  },
  {
    has: "diagram",
    shows: "a reply with a diagram",
    steps: textStep(1, flow),
  },
  {
    has: "server",
    shows: "an approval with a long command",
    steps: [
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "Bash",
          input: { command: longCommand },
          reason: null,
          question: "Run this command?",
          effect: "It builds the site on the server and starts it again.",
          fields: [{ label: "Command", value: longCommand }],
          body: null,
          calls: 1,
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "tests",
    shows: "an approval that you can give for the whole thread",
    steps: [
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "Bash",
          input: { command: "bun test" },
          reason: null,
          question: "Run the tests?",
          effect: "It runs a command.",
          fields: [
            { label: "Command", value: "bun test" },
            { label: "Folder", value: "/home/user/app" },
          ],
          body: null,
          calls: 1,
          options: [
            { id: "once", label: "Approve", kind: "allow_once" },
            {
              id: "always",
              label: grantLabel("bun test"),
              kind: "allow_always",
            },
            { id: "deny", label: "Deny", kind: "reject_once" },
          ],
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "plan",
    shows: "a plan that waits for your word",
    steps: [
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "ExitPlanMode",
          input: { plan },
          reason: null,
          question: "Build the plan?",
          effect: "",
          fields: [],
          body: null,
          calls: 1,
          options: [
            {
              id: "build-acceptEdits",
              label: "Build it (Accept edits)",
              kind: "allow_once",
              mode: "acceptEdits",
            },
            {
              id: "build-default",
              label: "Build it (Ask)",
              kind: "allow_once",
              mode: "default",
            },
            {
              id: "keep-planning",
              label: "Keep planning",
              kind: "reject_once",
            },
          ],
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "edit",
    shows: "an approval with the diff of an edit",
    steps: [
      ...editSteps.slice(0, 2),
      {
        kind: "approval",
        request: {
          step: 1,
          toolUseId: "tool-1",
          toolName: "Edit",
          input: formEdit,
          reason: null,
          question: "Edit `src/login-form.ts`?",
          effect: "It changes the file.",
          fields: [
            { label: "File", value: form },
            { label: "Replace", value: formEdit.old_string },
            { label: "With", value: formEdit.new_string },
          ],
          body: null,
          calls: 1,
        },
      },
      ...editSteps.slice(2),
      ...textStep(2, "You answered, so the turn went on."),
    ],
  },
  {
    has: "three",
    shows: "three questions on one card",
    steps: [
      ...textStep(1, "Before I open the pull request, I need three answers."),
      {
        kind: "question",
        request: {
          step: null,
          toolUseId: "tool-2",
          questions: [
            {
              question: "How should I land the migration?",
              header: "Migration",
              options: [
                {
                  label: "Run it now",
                  description:
                    "Restarts the database. Live runs pause for about 10s.",
                },
                {
                  label: "Wait for tonight",
                  description:
                    "Opens the pull request now. I run the migration at 02:00.",
                },
                {
                  label: "Skip the migration",
                  description: "Keeps the old column. The fix still works.",
                },
              ],
              multiSelect: false,
            },
            {
              question: "Which tests should I add?",
              header: "Tests",
              options: [
                { label: "Unit", description: "The rule alone." },
                { label: "Browser", description: "The whole form." },
              ],
              multiSelect: true,
            },
            {
              question: "Which branch takes the fix?",
              header: "Branch",
              options: [
                { label: "main", description: "It goes out today." },
                { label: "next", description: "It goes out on Monday." },
              ],
              multiSelect: false,
            },
          ],
        },
      },
      ...textStep(2, "You answered, so the turn went on."),
    ],
  },
  {
    has: "fix",
    shows: "a read, an edit with a diff, and a command",
    steps: [
      ...textStep(1, "I read the form first."),
      ...tool(2, "Read", { file_path: form }, formText),
      ...tool(3, "Edit", formEdit, "The file was updated.", { diff: formDiff }),
      ...tool(
        4,
        "Bash",
        { command: "bun test src/login-form.test.ts" },
        "3 pass\n0 fail",
      ),
      ...textStep(5, "The form keeps the whole password now. The tests pass."),
    ],
  },
  {
    has: "explain",
    shows: "a long reply with a list, a table and code",
    steps: textStep(1, explanation),
  },
  {
    has: "later",
    shows: "an approval that comes after 20s",
    steps: [
      { kind: "pause", ms: 20_000 },
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "Bash",
          input: { command: "bun run build" },
          reason: null,
          question: "Run the build?",
          effect: "It builds the site.",
          fields: [{ label: "Command", value: "bun run build" }],
          body: null,
          calls: 1,
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "links",
    shows: "links that open, and links that must not",
    steps: textStep(
      1,
      "Read [the guide](https://example.com/guide).\n\nThese do nothing: [a script](javascript:alert(1)), [a call](tel:5550100), [an app](maps://?q=example), [a file](src/login-form.ts:12).",
    ),
  },
  {
    has: "deploy",
    shows: "an approval that waits for you",
    steps: approvalSteps("bun run deploy", {
      question: "Run the deploy?",
      effect: "It deploys the site.",
    }),
  },
  {
    has: "wide",
    shows: "an approval of the longest command that an alert shows whole",
    // A word that is a bit longer than half a line leaves the rest of it
    // empty. So these words take more lines than one long word.
    steps: approvalSteps(
      `echo ${`${"W".repeat(13)} `.repeat(FIT_CHARACTERS).slice(0, FIT_CHARACTERS - 7)} Z`,
      {
        question: "Print the line?",
        effect: "It prints a wide line.",
      },
    ),
  },
  {
    has: "too long",
    shows: "an approval of a command that is too long for an alert",
    steps: approvalSteps(`echo ${"tiller ".repeat(30)}Z`, {
      question: "Print the line?",
      effect: "It prints a long line.",
    }),
  },
  {
    has: "release",
    shows: "an approval that only the thread can show whole",
    steps: [
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "Bash",
          input: { command: "git push origin main" },
          reason: null,
          question: "Run 2 commands?",
          effect: "It pushes the main branch.",
          fields: [{ label: "Command", value: "git push origin main" }],
          body: null,
          calls: 2,
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "choose",
    shows: "a question with two answers",
    steps: [
      {
        kind: "question",
        request: {
          step: null,
          toolUseId: "tool-1",
          questions: [
            {
              question: "Which limit does the password field use?",
              header: "Limit",
              options: [
                { label: "72 characters", description: "The bcrypt limit." },
                { label: "128 characters", description: "It needs a hash." },
              ],
              multiSelect: false,
            },
          ],
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
  },
  {
    has: "watch",
    shows: "a turn that runs until you stop it",
    steps: [
      ...textStep(1, "I watch the log until you stop me."),
      { kind: "hold" },
    ],
  },
  {
    has: "break",
    shows: "a turn that fails",
    steps: tool(
      1,
      "Bash",
      { command: "bun run build" },
      "error: Could not resolve ./missing",
      { failed: true },
    ),
    failed: "The agent stopped with an error.",
  },
]

/** The words of the cases, one line for each. */
export const caseLines = cases.map(({ has, shows }) => `${has}: ${shows}`)

export const script: DoorScript = {
  start: textStep(
    1,
    `I am a script, not a model. A message with one of these words shows a case:\n\n${caseLines
      .map((line) => `- ${line}`)
      .join("\n")}`,
  ),
  resume: textStep(1, "The turn went on after a restart."),
  messages: cases,
}

const threads = [
  "Say hello",
  "Please explain the login form",
  "Please fix the login form",
  "Please break the build",
  "Please watch the log",
  "Please release the new version",
  "Please choose the password limit",
  "Please deploy the site",
]

/** Three automations: two that repeat, one of them paused, and a reminder. */
const automations = (runner: string): AutomationCreate[] => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const run = {
    kind: "run",
    madeBy: { kind: "page" },
    runner,
    provider: "claude",
    model: "claude-opus-5-5",
    result: "new_thread",
    quiet: false,
  } as const
  const cron = (rule: string) =>
    ({ kind: "time", rule: { type: "cron", cron: rule, timeZone } }) as const
  return [
    {
      ...run,
      name: "Morning summary",
      prompt: "Please explain what changed since yesterday",
      trigger: cron("0 9 * * *"),
    },
    {
      ...run,
      name: "Weekly cleanup",
      prompt: "Please fix the small warnings",
      trigger: cron("0 17 * * 5"),
    },
    {
      kind: "reminder",
      name: "Stand-up",
      prompt: "The stand-up starts in 5m",
      madeBy: { kind: "page" },
      trigger: cron("55 9 * * 1-5"),
    },
  ]
}

/** Puts the threads and the automations on a new runner. */
export async function addSamples(runner: DoorRunner): Promise<void> {
  // One after the other, so the list has the order of this file.
  for (const text of threads) await runner.start(text)
  const { id } = (await runner.request("GET", "/v1/info")) as { id: string }
  const made: string[] = []
  for (const body of automations(id)) {
    const one = (await runner.request("POST", "/v1/automations", body)) as {
      id: string
    }
    made.push(one.id)
  }
  const [first, second] = made
  await runner.request("POST", `/v1/automations/${first}/run`, {})
  await runner.request("POST", `/v1/automations/${second}/pause`, {})
}
