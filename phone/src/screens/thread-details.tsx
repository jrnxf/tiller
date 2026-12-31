import { Stack, useRouter } from "expo-router"

import { Details } from "../thread/details"
import { useSheet } from "../ui/sheet"

export function ThreadDetails() {
  const router = useRouter()
  useSheet(() => router.back())
  return (
    <>
      <Stack.Screen
        options={{
          title: "Details",
          unstable_headerLeftItems: () => [
            {
              type: "button",
              label: "Close",
              identifier: "close-details",
              icon: { type: "sfSymbol", name: "xmark" },
              onPress: () => router.back(),
            },
          ],
        }}
      />
      <Details />
    </>
  )
}
