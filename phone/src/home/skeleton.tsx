// The shape of the list before the first answer of a machine. Each bar has the
// box of the text that comes, so the list does not move.
import { StyleSheet, View } from "react-native"

import { color, radius, space } from "../ui/theme"
import { cardBox, rowBox } from "./boxes"

import type { DimensionValue } from "react-native"

function Bar({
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

function Meta({ first, second }: { first: number; second: number }) {
  return (
    <View style={styles.meta}>
      <Bar width={first} />
      <Bar width={second} />
      <View style={styles.space} />
      <Bar width={18} height={10} />
    </View>
  )
}

function Card({
  title,
  buttons,
  command = false,
}: {
  title: number
  buttons: readonly number[]
  command?: boolean
}) {
  return (
    <View style={cardBox}>
      <Meta first={74} second={96} />
      <Bar width={title} height={15} line={20} top={3} />
      {command ? <Bar width="100%" height={33} top={8} round={8} /> : null}
      <View style={styles.buttons}>
        {buttons.map((width) => (
          <Bar key={width} width={width} height={36} round={radius.button} />
        ))}
      </View>
    </View>
  )
}

function Row({ title, chip }: { title: number; chip: boolean }) {
  return (
    <View style={rowBox}>
      <Meta first={46} second={104} />
      <Bar width={title} height={15} line={22} />
      {chip ? <Bar width={106} height={20} top={5} /> : null}
      <View style={styles.under} />
    </View>
  )
}

export function HomeSkeleton() {
  return (
    <View accessible accessibilityLabel="The threads are on their way">
      <View style={styles.label}>
        <Bar width={82} />
      </View>
      <Card title={162} buttons={[92, 68]} command />
      <Card title={244} buttons={[104, 138]} />
      <View style={styles.gap} />
      <Row title={256} chip={false} />
      <Row title={214} chip />
      <Row title={280} chip />
    </View>
  )
}

const styles = StyleSheet.create({
  line: { justifyContent: "center" },
  bar: { width: "100%", backgroundColor: color.bone },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.metaGap,
    height: 18,
  },
  space: { flex: 1 },
  buttons: { flexDirection: "row", gap: space.buttonGap, marginTop: 10 },
  label: {
    height: 32,
    justifyContent: "center",
    paddingHorizontal: space.screen,
  },
  gap: { height: 4 },
  under: {
    position: "absolute",
    left: space.screen,
    right: space.screen,
    bottom: 0,
    height: 1,
    backgroundColor: color.border,
  },
})
