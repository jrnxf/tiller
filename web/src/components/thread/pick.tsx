import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { ChoiceText, choiceLabels, hasLines } from "./pick-choice"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { usePickFocus } from "@/lib/pick-focus"

import type { PickView } from "@jrnxf/tiller/chat/client"

/**
 * A pick of the foot: the value of the stream, and a menu of its choices.
 * The new thread page and Settings show their picks with it too.
 */
export function Pick({
  pick,
  label,
  icon,
  field,
  side = "top",
  trigger,
  children = <span className="truncate">{pick.label}</span>,
  onPick,
}: {
  pick: PickView
  label: string
  icon?: React.ReactNode
  /** The text field, which gets the focus after a pick. None: the button. */
  field?: React.RefObject<HTMLElement | null>
  side?: "top" | "bottom"
  /** The button, in place of the one of the composer. */
  trigger?: React.ReactElement
  /** What the button shows. By default the label of the value. */
  children?: React.ReactNode
  onPick: (value: string, option: string) => void
}) {
  const noField = React.useRef<HTMLElement>(null)
  const focus = usePickFocus(field ?? noField)
  const id = React.useId()
  const column = (item: PickView, name: string) => (
    <DropdownMenuGroup className="min-w-0 flex-1">
      <DropdownMenuLabel>{name}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={item.waiting ?? item.value}
        onValueChange={(value: string) => {
          if (value !== item.value || item.waiting !== null)
            onPick(value, item.option)
        }}
      >
        {item.choices.map((choice) => (
          <DropdownMenuRadioItem
            key={choice.value}
            value={choice.value}
            closeOnClick={item !== pick || !pick.effort}
            onClick={focus.picked}
            title={item.option === "provider" ? choice.label : choice.value}
            {...choiceLabels(`${id}-${choice.value}`, choice)}
          >
            <ChoiceText id={`${id}-${choice.value}`} choice={choice} />
            {/* The empty model is the default of the agent. A runner that
                knows that model names it, so the row says it is the
                default, as the menu lists that model again by its id. */}
            {item.option === "model" &&
              choice.value === "" &&
              choice.label !== "Default" && (
                <span
                  data-slot="composer-pick-default"
                  className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground"
                >
                  default
                </span>
              )}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label}: ${pick.label}`}
        render={
          trigger ?? (
            <InputGroupButton
              size="pick"
              data-slot={`composer-pick-${pick.option}`}
              className="min-w-0"
            />
          )
        }
      >
        {icon}
        {children}
        {pick.waiting === null && (pick.effort?.waiting ?? null) === null ? (
          <ChevronDownIcon className="size-3 opacity-60" />
        ) : (
          <Spinner className="size-3" />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align="end"
        ref={focus.menu}
        finalFocus={focus.finalFocus}
        className={
          pick.effort ? "flex w-72" : hasLines(pick.choices) ? "w-85" : "w-48"
        }
      >
        {column(pick, label)}
        {pick.effort && (
          <div className="ml-1 w-28 border-l pl-1">
            {column(pick.effort, "Effort")}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
