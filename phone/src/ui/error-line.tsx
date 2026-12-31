import { CircleX } from "lucide-react-native"
import { StyleSheet, View } from "react-native"

import { Icon } from "./icon"
import { Text } from "./text"

/** Why the last press did not work, under the part that it is about. */
export function ErrorLine({ children }: { children: string }) {
  return (
    <View style={styles.line} accessibilityRole="alert">
      <View style={styles.icon}>
        <Icon as={CircleX} tone="fail" />
      </View>
      <Text look="body" tone="fail" style={styles.text}>
        {children}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "flex-start", gap: 7 },
  icon: { marginTop: 2 },
  text: { flex: 1 },
})
