import { Children } from "react"
import { StyleSheet, View } from "react-native"

import { color, height, radius, space } from "./theme"

import type { ReactNode } from "react"
import type { StyleProp, ViewStyle } from "react-native"

/** A card of rows, with a line between two rows. */
export function RowCard({ children }: { children: ReactNode }) {
  return (
    <View style={styles.card}>
      {Children.toArray(children).map((row, i) => (
        <View key={i}>
          {i > 0 ? <View style={styles.line} /> : null}
          {row}
        </View>
      ))}
    </View>
  )
}

export function CardRow({
  children,
  style,
}: {
  children: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  return <View style={[cardRow, style]}>{children}</View>
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: color.card,
    overflow: "hidden",
  },
  line: {
    height: 1,
    marginLeft: space.cardX,
    backgroundColor: color.border,
  },
  row: {
    minHeight: height.settingRow,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: space.cardX,
    paddingVertical: 9,
  },
})

/** The box of a row, for a row that takes a press. */
export const cardRow = styles.row
