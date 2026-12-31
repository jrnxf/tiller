// The facts of a thread, on a sheet over it.
import {
  contextUse,
  formatTokens,
  modelIdOf,
  modelNameIn,
  modelPick,
  spentText,
  threadSpent,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { useMemo, useSyncExternalStore, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"

import { Text } from "../ui/text"
import { color, radius, space } from "../ui/theme"

import type { ThreadView } from "./view"

export type DetailsFacts = {
  machine: string
  summary: ThreadRow | null
  log: ThreadView["log"]
}

// The thread stays open under its sheet and gives the facts, so the sheet
// opens no second stream.
let facts: DetailsFacts | null = null
const listeners = new Set<() => void>()

export const details = {
  give(next: DetailsFacts | null) {
    facts = next
    for (const listener of listeners) listener()
  },
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function Details() {
  const shown = useSyncExternalStore(subscribe, () => facts)
  return shown === null ? null : <Facts facts={shown} />
}

function Facts({ facts: { machine, summary, log } }: { facts: DetailsFacts }) {
  const { state, entries, before } = log
  const pick = modelPick(state)
  const model = pick?.value ?? null
  const name =
    pick === null || model === null ? null : modelNameIn(pick.choices, model)
  const spent = useMemo(
    () => threadSpent(summary?.spent, entries, before !== null),
    [summary?.spent, entries, before],
  )
  const id =
    pick === null || model === null ? null : modelIdOf(pick.choices, model)
  const context = useMemo(() => contextUse(entries, id), [entries, id])
  const rows: { label: string; value: string; start?: ReactNode }[] = [
    { label: "Runs on", value: machine },
  ]
  if (name !== null) rows.push({ label: "Model", value: name })
  if (spent !== null) rows.push({ label: "Spent", value: spentText(spent) })
  if (context !== null) {
    const { used, window, share, warn } = context
    rows.push({
      label: "Context",
      value: `${formatTokens(used)}${window === null ? "" : ` / ${formatTokens(window)}`}`,
      start:
        share === null ? null : (
          <View style={styles.meter}>
            <View
              style={[
                styles.used,
                { width: `${share * 100}%` },
                warn && styles.warn,
              ]}
            />
          </View>
        ),
    })
  }
  return (
    <View style={styles.sheet}>
      <View style={styles.card}>
        {rows.map(({ label, value, start }, at) => (
          <View
            key={label}
            accessible
            accessibilityLabel={`${label}, ${value}`}
            style={[styles.row, at > 0 && styles.line]}
          >
            <Text look="body">{label}</Text>
            <View style={styles.value}>
              {start}
              <Text look="body" tone="mutedFg" style={styles.words}>
                {value}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: space.screen, paddingTop: 72, paddingBottom: 28 },
  card: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: color.card,
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    paddingHorizontal: space.cardX,
    paddingVertical: 11,
  },
  line: { borderTopWidth: 1, borderColor: color.border },
  value: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  words: { flexShrink: 1, textAlign: "right" },
  meter: {
    width: 44,
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
    backgroundColor: color.fill,
  },
  used: { height: 4, borderRadius: 2, backgroundColor: color.mutedFg },
  warn: { backgroundColor: color.attnDot },
})
