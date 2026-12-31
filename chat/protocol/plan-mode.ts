// The two denies that the runner gives an ExitPlanMode call (more drivers
// spec 5.9). The runner sends the text, and an app reads the same text: the
// thread stays in plan mode, as the owner wants, so an app shows a deny as an
// answer, not as a failure.
export const EXIT_PLAN_TOOL = "ExitPlanMode"

// In a turn of the owner, the plan opens a card. This is "Keep planning", or
// a message that the owner typed while the card waited.

export const KEEP_PLANNING_DENY =
  "The owner wants to keep planning, so stay in plan mode. When a message of the owner says what to change, change the plan and call ExitPlanMode again. With no such message, end your turn: the owner will say what to change."

// In plan mode with no owner at the turn (an automation, or another agent),
// no card opens: the plan goes back as text to the one that asked for it.
//
// Stored events and runners of other versions hold this exact text, and an
// app matches it whole, so do not change it.
export const OWNER_PLAN_DENY =
  "The owner set this thread to plan mode, so stay in plan mode. Give your plan as text and end your turn. Do not call ExitPlanMode again: the owner changes the mode to leave plan."

/** True for the text of a deny that keeps the thread in plan mode. */
export function isPlanDeny(text: string): boolean {
  return text === KEEP_PLANNING_DENY || text === OWNER_PLAN_DENY
}
