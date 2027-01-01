// The projects of the machine, the last used one first.
import { NO_FOLDER, type RepositoryItem } from "@jrnxf/tiller/chat/client"
import { Stack, useRouter } from "expo-router"
import { Check, SquareDashed } from "lucide-react-native"
import { useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"

import { RepoMark } from "../home/meta"
import { useNewThreadView } from "../new-thread/use-new-thread"
import { cardRow, RowCard } from "../ui/card"
import { Icon } from "../ui/icon"
import { PressRow } from "../ui/press"
import { Text } from "../ui/text"
import { color, space } from "../ui/theme"

export function NewThreadProject() {
  const router = useRouter()
  const { items, item, machine, pickItem } = useNewThreadView()
  const [query, setQuery] = useState("")
  const words = query.trim().toLowerCase()
  const shown = items.filter(({ label, folder }) =>
    `${label} ${folder}`.toLowerCase().includes(words),
  )
  const hasNone = words === "" || NO_FOLDER.label.toLowerCase().includes(words)
  const pick = (next: RepositoryItem) => {
    pickItem(next)
    router.back()
  }
  return (
    // Not the scroll view itself: see `NewThread`.
    <View collapsable={false} style={styles.screen}>
      <Stack.Screen
        options={{
          title: "Project",
          headerSearchBarOptions: {
            placeholder: "Search",
            hideWhenScrolling: false,
            onChangeText: ({ nativeEvent }) => setQuery(nativeEvent.text),
            onCancelButtonPress: () => setQuery(""),
          },
        }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
      >
        {shown.length === 0 ? null : (
          <RowCard>
            {shown.map((one) => (
              <ProjectRow
                key={one.folder}
                item={one}
                // Two checkouts of one repository have one name.
                line={
                  items.some(
                    (other) => other !== one && other.label === one.label,
                  )
                    ? one.folder
                    : null
                }
                isOn={one.folder === item?.folder}
                onPick={pick}
              />
            ))}
          </RowCard>
        )}
        {hasNone ? (
          <RowCard>
            <ProjectRow
              item={NO_FOLDER}
              line={null}
              isOn={item?.none === true}
              onPick={pick}
            />
          </RowCard>
        ) : null}
        {shown.length === 0 && !hasNone ? (
          <Text look="note" tone="mutedFg" style={styles.none}>
            {`No project of ${machine?.name ?? "this machine"} has this name.`}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  )
}

function ProjectRow({
  item,
  line,
  isOn,
  onPick,
}: {
  item: RepositoryItem
  line: string | null
  isOn: boolean
  onPick: (item: RepositoryItem) => void
}) {
  return (
    <PressRow
      testID="pick-project"
      accessibilityLabel={line === null ? item.label : `${item.label}, ${line}`}
      accessibilityState={{ selected: isOn }}
      onPress={() => onPick(item)}
      style={cardRow}
    >
      {item.none === true ? (
        <Icon as={SquareDashed} size={18} />
      ) : (
        <RepoMark label={item.label} large />
      )}
      <View style={styles.words}>
        <Text look="rowTitle" numberOfLines={1}>
          {item.label}
        </Text>
        {line === null ? null : (
          <Text
            look="step"
            tone="mutedFg"
            numberOfLines={1}
            ellipsizeMode="head"
          >
            {line}
          </Text>
        )}
      </View>
      {isOn ? <Icon as={Check} size={18} tone="fg" /> : null}
    </PressRow>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  list: {
    paddingHorizontal: space.screen,
    paddingTop: 6,
    paddingBottom: 24,
    gap: 12,
  },
  words: { flex: 1 },
  none: { textAlign: "center", paddingTop: 24 },
})
