import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect"
import { SymbolView, type SFSymbol } from "expo-symbols"
import { StyleSheet } from "react-native"

import { Press } from "./press"
import { Text } from "./text"
import { dark } from "./theme"

import type { CommandId } from "../commands"

/** A pill of glass over the camera. It is dark in each appearance. */
export function GlassButton({
  id,
  label,
  icon,
  onPress,
}: {
  id: CommandId
  label: string
  icon: SFSymbol
  onPress: () => void
}) {
  return (
    <Press testID={id} accessibilityLabel={label} onPress={onPress}>
      <GlassView
        colorScheme="dark"
        style={[styles.pill, !isLiquidGlassAvailable() && styles.noGlass]}
      >
        <SymbolView name={icon} size={20} tintColor={dark.fg} />
        <Text look="glassButton" style={{ color: dark.fg }}>
          {label}
        </Text>
      </GlassView>
    </Press>
  )
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 20,
    borderRadius: 24,
  },
  // Before iOS 26.
  noGlass: { backgroundColor: "#ffffff24" },
})
