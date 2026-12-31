// What the scripted agent of `bun run dev` does (./dev.ts), and the threads
// and the automations that the page shows at its start. A message that holds a
// word of `cases` plays that case, also in a new thread, so each state of a
// thread is one message away.
import { textStep, type DoorRunner, type DoorScript } from "../e2e/support/door"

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

const cases: Case[] = [
  {
    has: "fix",
    shows: "a read, an edit with a diff, and a command",
    steps: [
      ...textStep(1, "I read the form first."),
      ...tool(2, "Read", { file_path: form }, formText),
      ...tool(
        3,
        "Edit",
        {
          file_path: form,
          old_string: "PASSWORD_MAX - 1",
          new_string: "PASSWORD_MAX",
        },
        "The file was updated.",
        { diff: formDiff },
      ),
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
    has: "deploy",
    shows: "an approval that waits for you",
    steps: [
      {
        kind: "approval",
        request: {
          step: null,
          toolUseId: "tool-1",
          toolName: "Bash",
          input: { command: "bun run deploy" },
          reason: null,
          question: "Run the deploy?",
          effect: "It deploys the site.",
          fields: [{ label: "Command", value: "bun run deploy" }],
          body: null,
          calls: 1,
        },
      },
      ...textStep(1, "You answered, so the turn went on."),
    ],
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
    model: "opus",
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
