// The shape of a web page until the page draws itself. The sizes are the ones
// of the web app at the width of a phone (`AutomationsBodySkeleton`,
// `SkeletonColumn`, `MetersSkeleton` and `ListTop` in web/src), so nothing moves.
import { StyleSheet, View } from "react-native"

import { Bar } from "../ui/bar"
import { color, radius, space } from "../ui/theme"

import type { PageName } from "./pages"

const tiles = [
  [192, 112],
  [176, 144],
] as const
const automations = [176, 144, 208, 128] as const

function Automations() {
  return (
    <View style={styles.automations}>
      <Bar width={240} line={20} />
      <View style={styles.field}>
        <Bar width={240} height={14} />
        <Bar width={28} height={28} round={14} />
      </View>
      <Bar width="80%" line={36} top={8} />
      <Bar width={64} line={24} top={28} />
      <View style={styles.tiles}>
        {tiles.map((row, at) => (
          <View key={row[0]} style={[styles.tileRow, at > 0 && styles.over]}>
            {row.map((name, side) => (
              <View key={name} style={[styles.tile, side > 0 && styles.beside]}>
                <Bar width={28} height={28} />
                <Bar width={name} line={20} top={8} />
                <Bar width={128} line={18} top={2} />
              </View>
            ))}
          </View>
        ))}
      </View>
      <Bar width={160} line={24} top={28} />
      <View style={styles.list}>
        {automations.map((name, at) => (
          <View key={name} style={[styles.automation, at > 0 && styles.over]}>
            <Bar width={28} height={28} />
            <View style={styles.fill}>
              <Bar width={name} line={22} />
              <Bar width={192} line={18} />
            </View>
            <Bar width={40} />
            <View style={styles.more} />
          </View>
        ))}
      </View>
    </View>
  )
}

function Board() {
  return (
    <>
      <View style={styles.boardBar}>
        <Bar width={84} />
      </View>
      <View style={styles.columns}>
        {[262, 222].map((width) => (
          <View key={width} style={{ width }}>
            <View style={styles.columnHead}>
              <Bar width={72} />
            </View>
            {[0, 1].map((at) => (
              <View key={at} style={styles.boardCard}>
                <Bar width={96} />
                <Bar width="100%" height={14} />
                <Bar width="100%" height={24} />
              </View>
            ))}
          </View>
        ))}
      </View>
    </>
  )
}

function Usage() {
  return (
    <View style={styles.usage}>
      <Bar width={64} line={28} />
      <View style={styles.meters}>
        {[0, 1].map((at) => (
          <View key={at} style={styles.meter}>
            <Bar width={112} line={16} />
            <Bar width={56} height={24} line={32} top={6} />
            <Bar width="100%" height={6} top={8} round={3} />
            <Bar width={96} line={16} top={10} />
          </View>
        ))}
      </View>
    </View>
  )
}

function Review() {
  return (
    <>
      <View style={styles.reviewBar}>
        <Bar width={88} height={14} />
      </View>
      <View style={styles.reviewTop}>
        <Bar width="100%" height={44} round={8} />
        <Bar width="100%" height={44} round={8} />
        <Bar width={176} height={14} line={44} />
      </View>
      {[132, 96, 164, 118].map((name) => (
        <View key={name} style={styles.file}>
          <Bar width={name} height={14} line={20} />
          <Bar width={64} line={18} />
        </View>
      ))}
    </>
  )
}

const shapes = {
  automations: Automations,
  board: Board,
  usage: Usage,
  review: Review,
} satisfies Record<PageName, () => React.JSX.Element>

export function PageSkeleton({
  page,
  title,
}: {
  page: PageName
  title: string
}) {
  const Shape = shapes[page]
  return (
    <View
      accessible
      accessibilityLabel={`${title} is on its way`}
      style={styles.all}
    >
      <Shape />
    </View>
  )
}

const box = {
  borderWidth: 1,
  borderColor: color.border,
  borderCurve: "continuous",
  backgroundColor: color.card,
} as const

const styles = StyleSheet.create({
  all: { flex: 1, overflow: "hidden", backgroundColor: color.bg },
  fill: { flex: 1 },
  over: { borderTopWidth: 1, borderColor: color.border },
  beside: { borderLeftWidth: 1, borderColor: color.border },
  automations: { paddingHorizontal: space.screen, paddingTop: 20 },
  field: {
    ...box,
    height: 48,
    marginTop: 8,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 14,
    paddingRight: 10,
  },
  tiles: {
    ...box,
    marginTop: 6,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  tileRow: { flexDirection: "row" },
  tile: { flex: 1, padding: 12, overflow: "hidden" },
  list: { marginTop: 6 },
  automation: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
  },
  more: { width: 28 },
  boardBar: {
    height: 52,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingRight: 52,
    borderBottomWidth: 1,
    borderColor: color.border,
  },
  columns: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    padding: 16,
    backgroundColor: color.page,
  },
  columnHead: { height: 28, justifyContent: "center", paddingHorizontal: 4 },
  boardCard: {
    ...box,
    gap: 8,
    marginTop: 8,
    padding: 11,
    borderRadius: 10,
  },
  usage: { paddingHorizontal: space.screen, paddingTop: 12 },
  meters: { gap: 12, marginTop: 4 },
  meter: {
    ...box,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 14,
    borderRadius: radius.card,
  },
  reviewBar: {
    height: 44,
    justifyContent: "center",
    paddingHorizontal: space.screen,
  },
  reviewTop: {
    gap: 8,
    paddingHorizontal: space.screen,
    paddingTop: 4,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderColor: color.border,
  },
  file: { height: 56, justifyContent: "center", paddingHorizontal: 16 },
})
