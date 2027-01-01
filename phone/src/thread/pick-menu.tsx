// A system menu that a tap opens. The keyboard stays up under it.
import { MenuView, type MenuAction } from "@react-native-menu/menu"
import { View, type StyleProp, type ViewStyle } from "react-native"

import type { ReactNode } from "react"

import type { CommandId } from "../commands"

type Choice = {
  value: string
  label: string
  line?: string | null
  isOn: boolean
  /** Its line says why it cannot be picked. */
  isOff?: boolean
}

export type PickGroup = {
  /** With a title, the choices open under it. */
  title?: string
  choices: readonly Choice[]
  onPick: (value: string) => void
}

export function PickMenu({
  id,
  title,
  label,
  groups,
  disabled = false,
  style,
  children,
}: {
  id: CommandId
  title: string
  /** For VoiceOver: what it picks, and what is on now. */
  label: string
  groups: readonly PickGroup[]
  disabled?: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const look = (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={style}
    >
      {children}
    </View>
  )
  if (disabled) return look
  const actions: MenuAction[] = groups.flatMap(
    ({ title: name, choices }, group) => {
      const items = choices.map((choice, at): MenuAction => ({
        id: `${group}:${at}`,
        title: choice.label,
        ...(choice.line ? { subtitle: choice.line } : {}),
        state: choice.isOn ? "on" : "off",
        ...(choice.isOff === true ? { attributes: { disabled: true } } : {}),
      }))
      if (name !== undefined) {
        return [
          {
            id: `group:${group}`,
            title: name,
            subtitle: choices.find(({ isOn }) => isOn)?.label ?? "",
            subactions: items,
          },
        ]
      }
      if (groups.length === 1) return items
      return [
        {
          id: `group:${group}`,
          title: "",
          displayInline: true,
          subactions: items,
        },
      ]
    },
  )
  return (
    <MenuView
      testID={id}
      title={title}
      actions={actions}
      shouldOpenOnLongPress={false}
      preferredMenuElementOrder="fixed"
      onPressAction={({ nativeEvent: { event } }) => {
        const [group, at] = event.split(":").map(Number)
        const picked = groups[group ?? -1]
        const choice = picked?.choices[at ?? -1]
        if (choice !== undefined && !choice.isOn) picked?.onPick(choice.value)
      }}
    >
      {look}
    </MenuView>
  )
}
