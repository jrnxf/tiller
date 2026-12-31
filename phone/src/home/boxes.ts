// The boxes of a card and a row, for the part and for its skeleton.
import { StyleSheet } from "react-native"

import { color, radius, space } from "../ui/theme"

const boxes = StyleSheet.create({
  card: {
    marginHorizontal: space.screen,
    marginBottom: space.cardGap,
    paddingHorizontal: space.cardX,
    paddingVertical: space.cardY,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: color.card,
  },
  row: {
    paddingHorizontal: space.screen,
    paddingTop: 11,
    paddingBottom: 12,
    backgroundColor: color.bg,
  },
})

export const cardBox = boxes.card
export const rowBox = boxes.row
