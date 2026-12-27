// The words that the rules and the history of a run share.

/** Why a due time started no run. The words of each one are in the UI. */
export type AutomationPassReason =
  /** Skipped: the last run of this automation still works. */
  | "still_working"
  /** Skipped: the last run waits on an approval or an answer. */
  | "waits_on_you"
  /** Skipped: a "Run now" while a command waits for the runner already. */
  | "waits_for_runner"
  /** Skipped: the runs of the day reached the limit. */
  | "daily_cap"
  /** Skipped: the owner paused or changed it while the events waited. */
  | "changed"
  /**
   * Missed: the runner was offline. Events that waited too long for a run
   * are missed with the reason of that run.
   */
  | "runner_away"
  /** Missed: the service did not run, or its fire failed on each try. */
  | "hub_away"

/** Who started a run: the trigger, or the owner with "Run now". */
export type AutomationRunBy = "trigger" | "owner"

/**
 * - held: the command waits for its runner, or for the receipt of it.
 * - works: the runner has it, or can have it.
 * - waits: its turn asks the owner, and nobody answered.
 * - ended: the run has an end.
 */
export type RunState = "held" | "works" | "waits" | "ended"
