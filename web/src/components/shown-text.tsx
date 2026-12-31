// A text with its hidden characters as chips (thread screens, the approval
// card and the thread rows). Each hidden character, and each long run of
// empty lines or spaces, comes as its own piece of the event, so the app draws the chip and model text cannot fake one.
// The approval card, the rows of the list and the phone cards share it, so
// a chip looks the same in each place.
import {
  blankName,
  holdsHidden,
  textPartSchema,
  type TextPart,
} from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"

type Chip = Exclude<TextPart, string>

/** The words of a chip: on it, for a screen reader, and in its explanation. */
function chipTexts(chip: Chip) {
  if ("hidden" in chip) {
    const name = `U+${chip.hidden.toString(16).toUpperCase().padStart(4, "0")}`
    return {
      name,
      label: `Hidden character ${name}`,
      why: `A hidden character, ${name}. The text holds it, but it shows nothing or changes how the text reads.`,
    }
  }
  const name = blankName(chip)
  return {
    name,
    label: name,
    why: `The text holds ${name} here. The card shows this mark in their place.`,
  }
}

// The look of a chip. It is inline with a line height of 1, so its border
// does not change the height of the line, and a ring (not an outline) marks
// its focus with no shift.
const chipClass =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the chip sits in text of 12 to 13.5px, so it takes a size relative to that text
  "mx-px rounded-sm border px-1 font-mono text-[0.8em] leading-none font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"

// The colors of a chip: the attention tone on the page, or the color of the
// text on a filled control. The attention tone on the fill of a primary
// button reads at a low contrast in both themes.
const chipTone = {
  page: "border-attn/50 bg-attn-soft text-attn",
  filled: "border-current/45 bg-transparent text-current",
}

/** The words and the look of the chip of a code point, for a line of code. */
export function hiddenChip(hidden: number) {
  const { name, label } = chipTexts({ hidden })
  return { name, label, className: cn(chipClass, chipTone.page) }
}

/**
 * A hidden character or a long run of nothing as a chip: its code point or
 * its size in a bordered pill, drawn by the app and not by the text, so model text cannot make one. VS Code
 * (1.63 and later) does the same in its editor: it highlights each
 * invisible character, with a hover that explains it. The explanation is a
 * Popover that opens on hover, focus and a tap: Base UI turns a Tooltip off
 * on touch, and names the hover Popover for this (an infotip). Inside a
 * button the chip is plain, since a control cannot hold another one: the
 * button takes the focus, and the label names the character.
 */
function HiddenChip({
  chip,
  interactive,
  filled,
}: {
  chip: Chip
  interactive: boolean
  filled: boolean
}) {
  const { name, label, why } = chipTexts(chip)
  const className = cn(chipClass, filled ? chipTone.filled : chipTone.page)
  // A screen reader reads the label of the chip and the text after it as
  // one word ("U+202Etxt.exe") unless a space comes between them. The space
  // is for the reader only, so the line keeps its look. The relative box
  // keeps the hidden space inside a line that cuts its end, so it cannot
  // widen the scroll area of the list.
  const gap = (
    <span className="relative">
      <span className="sr-only"> </span>
    </span>
  )
  if (!interactive) {
    return (
      <>
        <span
          data-slot="hidden-char"
          role="img"
          aria-label={label}
          className={className}
        >
          {name}
        </span>
        {gap}
      </>
    )
  }
  return (
    <>
      <Popover>
        <PopoverTrigger
          data-slot="hidden-char"
          aria-label={label}
          openOnHover
          delay={100}
          closeDelay={150}
          nativeButton={false}
          // The look is the chip's own, on the element that the trigger
          // renders, not a restyle of a shared trigger.
          render={<span className={className} />}
        >
          {name}
        </PopoverTrigger>
        <PopoverContent fit side="top">
          {why}
        </PopoverContent>
      </Popover>
      {gap}
    </>
  )
}

/**
 * A piece that the card can draw: text with no hidden character in it, or a
 * chip. A text piece that holds one would draw it raw, so the
 * list shows the text form, with its escapes, instead.
 */
function drawable(part: unknown): part is TextPart {
  // The rules of the protocol, so the card, the schema and the runner's
  // splitter cannot drift.
  if (!textPartSchema.safeParse(part).success) return false
  return typeof part !== "string" || !holdsHidden(part)
}

/**
 * A text of a card or a row: its pieces, with each hidden character as a
 * chip, when the event sends them, or else its text as it is. An older
 * runner sends no pieces, and its text holds each escape as text, such as
 * `⟨U+202E⟩`. A list with a piece that the card cannot draw shows the text
 * too. The pieces sit in one span, so the gap of a flex parent (a button)
 * does not come between them.
 */
export function ShownText({
  text,
  parts,
  interactive = true,
  filled = false,
}: {
  text: string
  parts: readonly unknown[] | undefined
  /**
   * False inside a control, or a row that is a link: the chips are plain,
   * and the control takes the focus.
   */
  interactive?: boolean
  /** True on a filled control, as a primary button: the chip takes its text color. */
  filled?: boolean
}) {
  if (!Array.isArray(parts) || !parts.every(drawable)) return text
  return (
    <span data-slot="shown-text">
      {parts.map((part, index) =>
        typeof part === "string" ? (
          // The pieces of one text never move, so their place is their key.
          <React.Fragment key={index}>{part}</React.Fragment>
        ) : (
          <HiddenChip
            key={index}
            chip={part}
            interactive={interactive}
            filled={filled}
          />
        ),
      )}
    </span>
  )
}
