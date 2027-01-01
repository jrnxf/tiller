import { StyleSheet, View } from "react-native"

import { color } from "./theme"

import type { DimensionValue } from "react-native"

/** A bar of a skeleton, in the box of the text that comes. */
export function Bar({
  width,
  height = 12,
  line = height,
  top = 0,
  round = 6,
}: {
  width: DimensionValue
  height?: number
  /** The height of the line of text that it stands for. */
  line?: number
  top?: number
  round?: number
}) {
  return (
    <View style={[styles.line, { width, height: line, marginTop: top }]}>
      <View style={[styles.bar, { height, borderRadius: round }]} />
    </View>
  )
}

const styles = StyleSheet.create({
  line: { maxWidth: "100%", justifyContent: "center" },
  bar: { width: "100%", backgroundColor: color.bone },
})
