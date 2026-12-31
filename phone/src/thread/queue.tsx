// The messages that wait for the next turn, tucked behind the composer.
import { CornerDownLeft, X } from "lucide-react-native"
import { StyleSheet, View } from "react-native"

import { Button } from "../ui/button"
import { Icon } from "../ui/icon"
import { Press } from "../ui/press"
import { font, Text } from "../ui/text"
import { radius } from "../ui/theme"
import { fromWords } from "./child"
import { useThreadParts } from "./context"
import { composerLine, queueGround } from "./tints"

import type { Compose, QueueRow } from "./compose"

/** The composer covers this part of the box. */
const TUCK = 18

export function Queue({ compose }: { compose: Compose }) {
  const { queue } = compose
  if (queue.length === 0) return null
  return (
    <View style={styles.box}>
      <View style={styles.head}>
        <Icon as={CornerDownLeft} size={12} />
        <Text look="label" tone="mutedFg" style={styles.medium}>
          {`${queue.length} queued for the next turn`}
        </Text>
      </View>
      {queue.map((row, at) => (
        <Row key={row.id} row={row} isFirst={at === 0} compose={compose} />
      ))}
    </View>
  )
}

function Row({
  row,
  isFirst,
  compose,
}: {
  row: QueueRow
  isFirst: boolean
  compose: Compose
}) {
  const { acting, steers } = compose
  const { summaries } = useThreadParts()
  const isBusy = acting !== null || row.isWaiting
  return (
    <View style={styles.row}>
      <Press
        testID="edit-queued"
        accessibilityLabel={row.text}
        accessibilityHint={
          row.canEdit ? "Takes it back to the message field" : undefined
        }
        disabled={!row.canEdit || isBusy}
        onPress={() => void compose.editQueued(row)}
        style={[styles.words, row.isWaiting && styles.waiting]}
      >
        <Text look="note" numberOfLines={1}>
          {row.text}
        </Text>
        {row.from === null ? null : (
          <Text look="age" tone="mutedFg" numberOfLines={1}>
            {fromWords(row.from, summaries)}
          </Text>
        )}
      </Press>
      <View>
        {steers && row.isOwn ? (
          <Button
            id="steer-queued"
            label="Steer"
            busy={acting === row.id}
            disabled={isBusy && acting !== row.id}
            onPress={() => void compose.steerQueued(row.id)}
          />
        ) : isFirst && !steers && compose.canStop ? (
          // The end of the turn starts the first message of the queue.
          <Button
            id="send-queued-now"
            label="Send now"
            busy={compose.isStopping}
            disabled={isBusy}
            onPress={compose.stop}
          />
        ) : null}
      </View>
      <Press
        testID="remove-queued"
        accessibilityLabel="Remove from the queue"
        disabled={isBusy}
        onPress={() => void compose.removeQueued(row.id)}
        style={styles.remove}
      >
        <Icon as={X} size={15} />
      </Press>
    </View>
  )
}

const styles = StyleSheet.create({
  box: {
    marginHorizontal: 12,
    marginBottom: -TUCK,
    paddingTop: 9,
    paddingBottom: TUCK + 8,
    paddingLeft: 14,
    paddingRight: 2,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: composerLine,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderCurve: "continuous",
    backgroundColor: queueGround,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  medium: { fontFamily: font.medium },
  // Each part takes a touch of 44, and the rows stay close.
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    marginVertical: -3,
    gap: 4,
  },
  words: { flex: 1, minHeight: 44, justifyContent: "center" },
  waiting: { opacity: 0.6 },
  remove: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
})
