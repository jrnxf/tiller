// A text of an agent with its hidden characters as chips, inside a `Text`.
import { chipTexts, drawableParts } from "@shared/thread/shown-parts"
import { Fragment } from "react"
import { StyleSheet, Text } from "react-native"

import { font } from "../ui/text"
import { color } from "../ui/theme"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

export function ShownText({
  text,
  parts,
  size = 11,
  filled = false,
}: {
  text: string
  parts: readonly TextPart[] | undefined
  /** The size of a chip: a bit smaller than the text around it. */
  size?: number
  /** On a filled button: the chip takes the color of the label. */
  filled?: boolean
}) {
  const pieces = drawableParts(parts)
  if (pieces === null) return text
  return pieces.map((part, at) => {
    // The pieces of one text never move, so their place is their key.
    if (typeof part === "string") return <Fragment key={at}>{part}</Fragment>
    const { name, label } = chipTexts(part)
    return (
      <Text
        key={at}
        accessibilityLabel={label}
        style={[styles.chip, { fontSize: size }, !filled && styles.onCard]}
      >
        {`\u00a0${name}\u00a0`}
      </Text>
    )
  })
}

const styles = StyleSheet.create({
  chip: { fontFamily: font.monoMedium },
  onCard: { color: color.attn, backgroundColor: color.attnSoft },
})
