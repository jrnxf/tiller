import { inTurn, isSnoozed, snoozeTimes } from "@jrnxf/tiller/chat/client"
import { useState, type ReactElement } from "react"

import { ContextMenu, MenuParts as Link } from "../ui/context-menu"
import {
  archive,
  copyLink,
  remove,
  rename,
  settle,
  snooze,
  unsettle,
  wake,
} from "./actions"
import { useSlowNow } from "./clock"
import { isSettledRow, type ThreadItem } from "./rows"
import { useStage } from "./stage"

/**
 * The menu of a card or a row. The views of the menu come with the touch,
 * long before the press is long enough, so a row at rest has none.
 */
export function ThreadMenu({
  item,
  children,
}: {
  item: ThreadItem
  children: (arm: () => void) => ReactElement
}) {
  const stage = useStage()
  const [armed, setArmed] = useState<string | null>(null)
  return (
    <ContextMenu
      menu={armed === item.key ? <Menu item={item} /> : null}
      onOpen={() => stage.hold("menu")}
      onClose={() => stage.release("menu")}
    >
      {children(() => setArmed(item.key))}
    </ContextMenu>
  )
}

function Menu({ item }: { item: ThreadItem }) {
  const { machine, thread } = item
  const now = useSlowNow(30_000)
  // A machine that is off takes nothing. The link still works later.
  const isOff = machine.isOff
  return (
    <Link.Menu title="">
      <Link.Menu inline title="">
        {isSettledRow(item) ? (
          <Link.MenuAction
            icon="arrow.uturn.backward.circle"
            disabled={isOff}
            onPress={() => unsettle(item)}
          >
            Un-settle
          </Link.MenuAction>
        ) : (
          <Link.MenuAction
            icon="checkmark.circle"
            disabled={isOff || inTurn(thread.summary)}
            onPress={() => settle(item)}
          >
            Settle
          </Link.MenuAction>
        )}
        {isSnoozed(thread, now) ? (
          <Link.MenuAction
            icon="alarm"
            disabled={isOff}
            onPress={() => wake(item)}
          >
            Wake Now
          </Link.MenuAction>
        ) : isOff ? (
          <Link.MenuAction icon="alarm" disabled>
            Snooze Until
          </Link.MenuAction>
        ) : (
          <Link.Menu title="Snooze Until" icon="alarm">
            {snoozeTimes(now).map(({ id, label, time, at }) => (
              <Link.MenuAction
                key={id}
                subtitle={time}
                onPress={() => snooze(item, at)}
              >
                {label}
              </Link.MenuAction>
            ))}
          </Link.Menu>
        )}
      </Link.Menu>
      <Link.Menu inline title="">
        <Link.MenuAction
          icon="pencil"
          disabled={isOff}
          onPress={() => rename(item)}
        >
          Rename
        </Link.MenuAction>
        <Link.MenuAction icon="link" onPress={() => copyLink(item)}>
          Copy Link
        </Link.MenuAction>
        <Link.MenuAction
          icon="archivebox"
          disabled={isOff}
          onPress={() => archive(item)}
        >
          Archive
        </Link.MenuAction>
      </Link.Menu>
      <Link.Menu inline title="">
        <Link.MenuAction
          icon="trash"
          destructive
          disabled={isOff}
          onPress={() => remove(item)}
        >
          Delete
        </Link.MenuAction>
      </Link.Menu>
    </Link.Menu>
  )
}
