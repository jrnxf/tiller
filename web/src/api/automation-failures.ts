// What a failed run says, and what the owner can do about it (automations
// spec 5.11). The reason of a run is a code of the service, of the runner or
// of the turn. No code shows on the screen.
import { cutTurnLine } from "@jrnxf/tiller/chat/client"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

export type FailureNames = {
  /** A reminder sends a push, and it has no run. */
  kind: Automation["kind"]
  /** The Mac of the automation: "This Mac". */
  runner: string
  /** The agent: "Claude". */
  provider: string
}

export type Failure = {
  /** What happened, for a run whose history holds no sentence of its own. */
  what: string
  /** What to do now. */
  todo: string
}

type Row = readonly [
  what: string | null,
  todo: string | ((names: FailureNames) => string),
]

const AGENT_ERROR: Row = [
  "The agent stopped with an error.",
  "Open the thread to see the error. Then start the run again.",
]
const FOLDER: Row = [
  "The runner cannot work in this folder.",
  ({ runner }) => `Fix the folder on ${runner}, or pick another one with Edit.`,
]

/** A Map, so a code such as `constructor` finds no inherited key. */
const FAILURES = new Map<string, Row>([
  // The service, before it sends the run and while it follows it.
  [
    "mode_too_wide",
    [
      "The permission mode is wider than your default mode.",
      "Pick a narrower mode with Edit.",
    ],
  ],
  [
    "runner_too_old",
    [
      "The machine has an older tiller.",
      ({ runner }) => `Update tiller on ${runner}. Then start the run again.`,
    ],
  ],
  [
    "runner_removed",
    [
      "The machine of this automation was removed.",
      "Make the automation again on another machine.",
    ],
  ],
  [
    "runner_unknown",
    [
      "The machine of this automation is not known.",
      "Make the automation again on another machine.",
    ],
  ],
  [
    "thread_gone",
    [
      "The thread was deleted before the run ended.",
      "The next run makes a new thread.",
    ],
  ],
  [
    "never_started",
    [
      "The run did not start.",
      ({ runner }) =>
        `Make sure that tiller runs on ${runner}. Then start the run again.`,
    ],
  ],
  [
    "fire_failed",
    [
      "The machine could not start the run.",
      ({ runner }) =>
        `The next run tries again. The log of tiller on ${runner} has the cause.`,
    ],
  ],
  [
    "push_not_set_up",
    [
      "The reminder reached no device.",
      "Turn on push notifications on your phone, or give the reminder a thread.",
    ],
  ],
  [
    "mailbox_full",
    [
      "Too many messages wait for the machine.",
      ({ runner }) =>
        `Open tiller on ${runner}, so that it takes the messages that wait.`,
    ],
  ],
  // The runner, when it refuses the run.
  [
    "command_unknown",
    [
      "The machine has an older tiller.",
      ({ runner }) => `Update tiller on ${runner}. Then start the run again.`,
    ],
  ],
  [
    "folder_untrusted",
    [
      "The folder is not trusted.",
      ({ runner }) =>
        `On ${runner}, start a thread in the folder and trust it. Then start the run again.`,
    ],
  ],
  [
    "folder_missing",
    [
      "The folder does not exist.",
      ({ runner }) =>
        `Put the folder back on ${runner}, or pick another one with Edit.`,
    ],
  ],
  ["folder_check_failed", FOLDER],
  ["git_folder_exposed", FOLDER],
  [
    "git_command_unapproved",
    [
      "A git setting of the repository runs a command that you did not approve.",
      ({ runner }) =>
        `On ${runner}, start a thread in the folder and approve the command. Then start the run again.`,
    ],
  ],
  [
    "not_a_repository",
    ["The folder is not in a git repository.", "Pick a repository with Edit."],
  ],
  [
    "worktree_failed",
    [
      "The worktree of the run could not be made.",
      "Fix the cause in the repository. Then start the run again.",
    ],
  ],
  [
    "worktree_gone",
    [
      "The worktree of the thread is gone.",
      "Archive the thread and unarchive it. That makes the worktree again.",
    ],
  ],
  [
    "provider_unavailable",
    [
      "The agent is not ready on the machine.",
      ({ provider, runner }) =>
        `Install ${provider} on ${runner} and sign in to it. Then start the run again.`,
    ],
  ],
  [
    "agent_unknown",
    [
      "The machine does not have this agent.",
      ({ runner }) =>
        `Add the agent on ${runner}, or pick another one with Edit.`,
    ],
  ],
  [
    "option_unknown",
    [
      "The agent does not know the model, the effort or the mode.",
      "Pick them again with Edit.",
    ],
  ],
  [
    "message_too_large",
    ["The prompt is too long.", "Make the prompt shorter with Edit."],
  ],
  // The end of a turn.
  [
    "rate_limited",
    [
      "The agent reached a limit of your plan.",
      "Start the run again after the limit resets.",
    ],
  ],
  ["error_during_execution", AGENT_ERROR],
  ["driver_error", AGENT_ERROR],
  ["driver_failed", AGENT_ERROR],
  [
    "driver_stopped",
    ["The agent was stopped before it ended.", "Start the run again."],
  ],
  [
    "max_tokens",
    [
      "The agent reached its token limit.",
      "Ask for less in the prompt, or pick another model with Edit.",
    ],
  ],
  [
    "max_turn_requests",
    [
      "The agent reached its limit of model requests.",
      "Ask for less in the prompt with Edit.",
    ],
  ],
  [
    "refusal",
    ["The agent refused the prompt.", "Change the prompt with Edit."],
  ],
  // A restart of the runner cut the turn. `cutTurnLine` says what happened.
  [
    "runner_restart_approval",
    [null, "The question is gone. Start the run again."],
  ],
  [
    "runner_restart_limit",
    [null, "Open the thread and send a message to go on."],
  ],
  [
    "runner_restart_setting",
    [null, "Open the thread and send a message to go on."],
  ],
  ["runner_restart_no_session", [null, "Start the run again."]],
])

/** The words of a failure. A code that this app does not know gets some too. */
export function failureOf(reason: string | null, names: FailureNames): Failure {
  const row = FAILURES.get(reason ?? "")
  if (
    names.kind === "reminder" &&
    (row === undefined || reason === "fire_failed")
  ) {
    return {
      what: "The machine could not send the reminder.",
      todo: `Press Send now to send it. The log of tiller on ${names.runner} has the cause.`,
    }
  }
  if (row === undefined) {
    return {
      what: "The run stopped with an error.",
      todo: "Start the run again. If it fails again, change it with Edit.",
    }
  }
  const [what, todo] = row
  return {
    what: what ?? cutTurnLine(reason ?? "") ?? "The run stopped with an error.",
    todo: typeof todo === "string" ? todo : todo(names),
  }
}
