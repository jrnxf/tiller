// The text of the app: one look for each use, from the design tokens. Each look
// follows the text size of iOS (Dynamic Type), by the ramp of its style: a
// large title grows less than a line of text.
import {
  StyleSheet,
  Text as NativeText,
  type TextProps as NativeProps,
} from "react-native"

import { color } from "./theme"

import type { ColorName } from "./tokens"

/** The names of the fonts in the app file (`expo-font` in app.json). */
export const font = {
  regular: "Geist-Regular",
  medium: "Geist-Medium",
  strong: "Geist-SemiBold",
  mono: "GeistMono-Regular",
  monoMedium: "GeistMono-Medium",
} as const

const looks = StyleSheet.create({
  largeTitle: {
    fontFamily: font.strong,
    fontSize: 34,
    lineHeight: 41,
    letterSpacing: -0.6,
  },
  statement: { fontFamily: font.strong, fontSize: 20, lineHeight: 26 },
  navTitle: { fontFamily: font.strong, fontSize: 17, lineHeight: 22 },
  threadTitle: { fontFamily: font.strong, fontSize: 15, lineHeight: 19 },
  rowTitle: { fontFamily: font.regular, fontSize: 16, lineHeight: 22 },
  rowTitleStrong: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  cardTitle: { fontFamily: font.medium, fontSize: 16, lineHeight: 20 },
  lead: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 22 },
  primaryButton: { fontFamily: font.strong, fontSize: 16, lineHeight: 22 },
  glassButton: { fontFamily: font.medium, fontSize: 16, lineHeight: 22 },
  button: { fontFamily: font.medium, fontSize: 15, lineHeight: 20 },
  note: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  step: { fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  meta: { fontFamily: font.regular, fontSize: 12, lineHeight: 16 },
  label: { fontFamily: font.strong, fontSize: 12, lineHeight: 16 },
  age: {
    fontFamily: font.regular,
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ["tabular-nums"],
  },
  command: { fontFamily: font.mono, fontSize: 13, lineHeight: 19 },
})

export type TextLook = keyof typeof looks

const ramp: Record<TextLook, NativeProps["dynamicTypeRamp"]> = {
  largeTitle: "largeTitle",
  statement: "title3",
  navTitle: "headline",
  threadTitle: "subheadline",
  rowTitle: "callout",
  rowTitleStrong: "callout",
  cardTitle: "callout",
  lead: "callout",
  body: "subheadline",
  primaryButton: "callout",
  glassButton: "callout",
  button: "subheadline",
  note: "subheadline",
  step: "footnote",
  meta: "caption1",
  label: "caption1",
  age: "caption2",
  command: "footnote",
}

export type TextProps = NativeProps & {
  look?: TextLook
  tone?: ColorName
}

export function Text({
  look = "body",
  tone = "fg",
  style,
  ...props
}: TextProps) {
  return (
    <NativeText
      dynamicTypeRamp={ramp[look]}
      {...props}
      style={[looks[look], { color: color[tone] }, style]}
    />
  )
}
