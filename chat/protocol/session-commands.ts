// The one rule of the slash command list on the wire (thread protocol spec
// 5.3): a reader that says it knows the rule gets the list only when it
// changes. The list is up to 64 KiB, and most state changes keep it. The
// thread stream of a runner, the thread stream of a hub and the line of a
// runner to its hub each send a state through this rule.
import type { SlashCommand } from "./session"

/** Whether two lists have the same rows in the same order. */
export function sameCommands(
  a: readonly SlashCommand[],
  b: readonly SlashCommand[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

type WithCommands = { commands?: SlashCommand[]; commandsKept?: true }

export type CommandsOnChange = {
  /**
   * The state as this reader gets it: with the list, `[]` for none, when the
   * reader does not hold it. Else with `commandsKept` and no list.
   */
  next<S extends WithCommands>(state: S): S
  /** The reader dropped its state: the next one holds the list again. */
  forget(): void
}

/** What one reader holds. Make one for each connect, never for longer. */
export function commandsOnChange(): CommandsOnChange {
  let held: readonly SlashCommand[] | null = null
  return {
    next(state) {
      const list = state.commands ?? []
      if (held !== null && sameCommands(held, list)) {
        const { commands: _, ...rest } = state
        return { ...rest, commandsKept: true } as typeof state
      }
      held = list
      return { ...state, commands: list }
    },
    forget() {
      held = null
    },
  }
}
