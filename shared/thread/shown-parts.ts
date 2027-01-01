// The pieces of a text that an agent wrote, for the web app and the phone app.
// Each hidden character, and each long run of nothing, comes as its own piece
// of the event, so the app draws it as a chip and model text cannot fake one.
import {
  blankName,
  holdsHidden,
  textPartSchema,
  type TextPart,
} from "@jrnxf/tiller/chat/protocol"

export type Chip = Exclude<TextPart, string>

/** The words of a chip: on it, for a screen reader, and in its explanation. */
export function chipTexts(chip: Chip) {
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

/**
 * A piece that an app can draw: text with no hidden character in it, or a
 * chip. A text piece that holds one would draw it raw.
 */
function drawable(part: unknown): part is TextPart {
  // The rules of the protocol, so the card, the schema and the runner's
  // splitter cannot drift.
  if (!textPartSchema.safeParse(part).success) return false
  return typeof part !== "string" || !holdsHidden(part)
}

/**
 * The pieces to draw, or null for the text as it is. An older runner sends no
 * pieces, and its text holds each escape as text, such as `⟨U+202E⟩`. A list
 * with a piece that the app cannot draw shows the text too.
 */
export function drawableParts(
  parts: readonly unknown[] | undefined,
): readonly TextPart[] | null {
  return Array.isArray(parts) && parts.every(drawable) ? parts : null
}
