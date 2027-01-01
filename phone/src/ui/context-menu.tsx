// The menu of a long press, by the system. It is the menu that `Link` of
// expo-router draws. `Link` itself tells nobody when a menu with no preview
// opens, and a list must stand still under an open menu. So this file uses the
// native view of `Link`. The version of expo-router is exact, and an update
// that moves these two files fails the type check here.
import { Link } from "expo-router"
import { NativeMenuContext } from "expo-router/build/link/NativeMenuContext"
import { NativeLinkPreview } from "expo-router/build/link/preview/native"
import { StyleSheet } from "react-native"

import type { ReactElement } from "react"

/**
 * `children`: one native view. `menu`: a `Link.Menu`, or null while no finger
 * is on the view. The system asks for it when the press is long enough, so a
 * list needs no menu for each of its rows.
 */
export function ContextMenu({
  children,
  menu,
  onOpen,
  onClose,
}: {
  children: ReactElement
  menu: ReactElement | null
  onOpen: () => void
  onClose: () => void
}) {
  return (
    <NativeLinkPreview
      previewActivationPath={undefined}
      disableForceFlatten
      onDidPreviewOpen={onOpen}
      onPreviewWillClose={onClose}
      style={styles.box}
    >
      <NativeMenuContext value={true}>
        {children}
        {menu}
      </NativeMenuContext>
    </NativeLinkPreview>
  )
}

export { Link as MenuParts }

const styles = StyleSheet.create({ box: { display: "contents" } })
