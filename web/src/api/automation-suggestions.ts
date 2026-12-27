// The suggestions of the Automations page (automations spec 5.16), as plain
// data: a new one needs no code. A suggestion fills the sentence field and
// makes nothing by itself. These are the first rows. Issue 18 moves the list
// to a JSON file with a schema and gives it the other ones.
import type { Automation, AutomationResult } from "@jrnxf/tiller/chat/protocol"

export type AutomationSuggestion = {
  /** Stable: the icon and a test name it. */
  id: string
  name: string
  kind: "reminder" | "run"
  /** The task, as one sentence that starts with a verb. */
  prompt: string
  /** Five cron fields, in the zone of the device. */
  cron: string
  /** The rule in the words of the owner. It opens the sentence. */
  when: string
  /** Where the output of a run goes. A reminder has none. */
  result?: AutomationResult
  quiet?: boolean
  /** The tools that the agent needs. */
  tools: readonly string[]
}

export const automationSuggestions: readonly AutomationSuggestion[] = [
  {
    id: "merge-ready",
    name: "Get my pull requests merge-ready",
    kind: "run",
    prompt:
      "Get my open pull requests merge-ready: fix failing checks, answer the review comments and bring each branch up to date. Do not merge.",
    cron: "0 */2 * * 1-5",
    when: "Every 2 hours on weekdays",
    result: "fresh_session",
    tools: ["pull_requests", "shell"],
  },
  {
    id: "standup",
    name: "Write my standup",
    kind: "run",
    prompt:
      "Write my standup from my commits, pull requests and threads since the last working day.",
    cron: "0 9 * * 1-5",
    when: "Every weekday at 9:00 AM",
    result: "fresh_session",
    tools: ["threads", "git", "pull_requests"],
  },
  {
    id: "main-red",
    name: "Tell me when main goes red",
    kind: "run",
    prompt:
      "Check the last CI run on the main branch, and tell me only when it goes red.",
    cron: "0 * * * 1-5",
    when: "Every hour on weekdays",
    result: "fresh_session",
    quiet: true,
    tools: ["shell"],
  },
  {
    id: "remind-review",
    name: "Remind me to review open pull requests",
    kind: "reminder",
    prompt: "Review open pull requests",
    cron: "0 16 * * 1-5",
    when: "Every weekday at 4:00 PM",
    tools: [],
  },
]

/** The name of the automation that a suggestion makes. */
export const suggestedName = ({
  kind,
  name,
  prompt,
}: AutomationSuggestion): string => (kind === "reminder" ? prompt : name)

const taskOf = ({ kind, prompt }: AutomationSuggestion): string => {
  const task = prompt.slice(0, 1).toLowerCase() + prompt.slice(1)
  return kind === "reminder" ? `remind me to ${task}` : task
}

/** The sentence that a press puts in the field. */
export const suggestionSentence = (suggestion: AutomationSuggestion): string =>
  `${suggestion.when}, ${taskOf(suggestion)}`

/** The text still asks for the task of the suggestion, maybe at another time. */
export const isFromSuggestion = (
  text: string,
  suggestion: AutomationSuggestion,
): boolean => text.trim().endsWith(taskOf(suggestion))

/**
 * The suggestions of the grid at rest: first those that the owner has no
 * automation for, by their names. The other ones fill the grid, so it always
 * has the shape of its skeleton.
 */
export function leadingSuggestions(
  suggestions: readonly AutomationSuggestion[],
  automations: readonly Pick<Automation, "name">[],
  count: number,
): AutomationSuggestion[] {
  const held = new Set(automations.map(({ name }) => name.toLowerCase()))
  const isHeld = (one: AutomationSuggestion) =>
    held.has(suggestedName(one).toLowerCase())
  return suggestions
    .toSorted((a, b) => Number(isHeld(a)) - Number(isHeld(b)))
    .slice(0, count)
}
