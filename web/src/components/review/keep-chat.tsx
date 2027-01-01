// Keeps the line that the owner reads in the chat at its place when the
// review opens and closes beside it (review screen spec 3.1). The chat then
// takes another width and wraps again. Chromium keeps the line by itself.
// WebKit does not when the chat gets wider: it cuts the scroll place to the
// new end first, and the chat stays there.
import * as React from "react"

import {
  type ConversationFollow,
  useConversationFollow,
} from "@/components/ai/conversation"

type Props = {
  /** The review is beside the chat, and takes width from it. */
  beside: boolean
  viewport: React.RefObject<HTMLElement | null>
  /** A chat that follows its end stays at its end. */
  follow: React.RefObject<ConversationFollow> | null
}

export function KeepChat(props: Omit<Props, "follow">) {
  return <Keeper {...props} follow={useConversationFollow()} />
}

// Only a class gets a call between the render and the change of the page.
class Keeper extends React.Component<Props> {
  override getSnapshotBeforeUpdate(before: Props): (() => void) | null {
    const { beside, viewport, follow } = this.props
    const view = viewport.current
    if (before.beside === beside || view === null || follow?.current === "end")
      return null
    const line = lineAtTop(view)
    if (line === null) return null
    const placeOf = () =>
      line.getBoundingClientRect().top - view.getBoundingClientRect().top
    const place = placeOf()
    return () => {
      view.scrollTop += placeOf() - place
    }
  }

  override componentDidUpdate(
    _props: Props,
    _state: unknown,
    putBack: (() => void) | null,
  ) {
    putBack?.()
  }

  override render() {
    return null
  }
}

/** The smallest block at the top of the view: a paragraph, a row, a step. */
function lineAtTop(view: HTMLElement): Element | null {
  const { top } = view.getBoundingClientRect()
  const inView = (element: Element) =>
    element.getBoundingClientRect().bottom > top + 1
  let line: Element | null = null
  let next = boxesIn(view).find(inView)
  while (
    next !== undefined &&
    !getComputedStyle(next).display.startsWith("inline")
  ) {
    line = next
    next = boxesIn(next).find(inView)
  }
  return line
}

/** The parts in a box that have a height. A part with no box gives its own. */
const boxesIn = (box: Element): Element[] =>
  [...box.children].flatMap((child) =>
    child.getBoundingClientRect().height > 0
      ? [child]
      : getComputedStyle(child).display === "contents"
        ? boxesIn(child)
        : [],
  )
