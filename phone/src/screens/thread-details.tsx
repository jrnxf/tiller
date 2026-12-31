import { Stack, useRouter } from "expo-router"

import { Details } from "../thread/details"

export function ThreadDetails() {
  const router = useRouter()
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
