import { memo } from "react"
import { useWindowDimensions, View } from "react-native"

import { PressRow } from "../ui/press"
import { Text } from "../ui/text"
import { rowBox, rowLine } from "./boxes"
import { MetaLine } from "./meta"
import { useStage } from "./stage"

import type { WaitingItem } from "./rows"

/** A new thread that waits on this phone. Its screen can take it back. */
export const WaitingRow = memo(function WaitingRow({
  item,
  onOpen,
}: {
  item: WaitingItem
  onOpen: (item: WaitingItem) => void
}) {
  const stage = useStage()
  const { fontScale } = useWindowDimensions()
  const { machine, title, place, state, isRefused } = item
  return (
    <PressRow
      testID="open-waiting-thread"
      accessibilityLabel={`${title}. ${state}. ${machine.isOff ? machine.offWords : machine.name}`}
      onPress={() => {
        if (!stage.closeSwiped()) onOpen(item)
      }}
      style={rowBox}
    >
      <MetaLine
        machine={machine}
        label={place}
        end={
          <Text look="age" tone={isRefused ? "fail" : "mutedFg"}>
            {state}
          </Text>
        }
      />
      <Text
        look="rowTitle"
        tone="softFg"
        numberOfLines={fontScale > 1.2 ? 2 : 1}
      >
        {title}
      </Text>
      <View style={rowLine} />
    </PressRow>
  )
})
