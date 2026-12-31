// The text of a choice of a pick, in the menu of the desktop and in the sheet
// of the phone: its name, and under it the line that says what it does.
import type { PickChoice } from "@jrnxf/tiller/chat/client"

/** Whether a choice of the pick has a line, so its list gets more width. */
export function hasLines(choices: readonly PickChoice[]): boolean {
  return choices.some(({ line }) => line !== undefined)
}

/**
 * The row reads as its name, with the line as its description, so a screen
 * reader says the name first and a search by name still finds it.
 */
export function choiceLabels(id: string, choice: PickChoice) {
  return choice.line === undefined
    ? {}
    : { "aria-labelledby": `${id}-name`, "aria-describedby": `${id}-line` }
}

export function ChoiceText({ id, choice }: { id: string; choice: PickChoice }) {
  if (choice.line === undefined) {
    return <span className="truncate">{choice.label}</span>
  }
  return (
    <span className="flex min-w-0 flex-col">
      <span id={`${id}-name`} className="truncate">
        {choice.label}
      </span>
      {/* An ACP agent can send a long line: it ends in an ellipsis. A narrow
          phone gives it two rows, as the lines of Codex need them there. */}
      <span
        id={`${id}-line`}
        className="line-clamp-1 text-xs/4 wrap-anywhere text-muted-foreground max-[374px]:line-clamp-2"
      >
        {choice.line}
      </span>
    </span>
  )
}
