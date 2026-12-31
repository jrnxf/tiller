// The menu of Home: the machines, and the web pages of each one.
import { homePages, type PageName } from "../page/pages"

import type { NativeStackNavigationOptions } from "expo-router"

import type { CommandId } from "../commands"
import type { MachineView } from "../machines/use-machines"

type Item = ReturnType<
  NonNullable<NativeStackNavigationOptions["unstable_headerRightItems"]>
>[number]
type Entry = Extract<Item, { type: "menu" }>["menu"]["items"][number]

const isOff = ({ state }: MachineView) =>
  state !== "connected" && state !== "connecting"

const wordsOf = ({ state, words }: MachineView) =>
  state === "away" ? "Does not answer" : words

/**
 * A submenu with a second line. The bar takes it as `subtitle`, and the types
 * of expo-router do not name it yet.
 */
function withLine(entry: Entry, subtitle: string | null): Entry {
  if (subtitle === null) return entry
  const both = { ...entry, subtitle }
  return both
}

export function homeMenu({
  machines,
  usage,
  openMachines,
  openPage,
}: {
  machines: readonly MachineView[]
  /** The line of Usage. */
  usage: string | null
  openMachines: () => void
  openPage: (machine: MachineView, page: PageName) => void
}): Item[] {
  const connected = machines.filter(({ state }) => state === "connected")
  const [first] = machines
  const pages = homePages.map(({ page, id, title, icon }): Entry => {
    const line = page === "usage" ? usage : null
    const look = {
      label: title,
      identifier: id satisfies CommandId,
      icon: { type: "sfSymbol" as const, name: icon },
    }
    // With one machine there is nothing to choose.
    if (machines.length === 1 && first !== undefined) {
      return {
        type: "action",
        ...look,
        description: isOff(first) ? wordsOf(first) : (line ?? undefined),
        disabled: isOff(first),
        onPress: () => openPage(first, page),
      }
    }
    return withLine(
      {
        type: "submenu",
        ...look,
        items: machines.map((machine) => ({
          type: "action",
          label: machine.name,
          description: isOff(machine) ? wordsOf(machine) : undefined,
          disabled: isOff(machine),
          icon: { type: "sfSymbol", name: "desktopcomputer" },
          onPress: () => openPage(machine, page),
        })),
      },
      line,
    )
  })
  return [
    {
      type: "menu",
      label: "More",
      icon: { type: "sfSymbol", name: "ellipsis" },
      identifier: "home-menu",
      menu: {
        items: [
          {
            type: "action",
            label: "Machines",
            description: `${connected.length} connected`,
            icon: { type: "sfSymbol", name: "laptopcomputer" },
            onPress: openMachines,
          },
          ...(machines.length === 0
            ? []
            : [
                {
                  type: "submenu" as const,
                  label: "",
                  inline: true,
                  items: pages,
                },
              ]),
        ],
      },
    },
  ]
}
