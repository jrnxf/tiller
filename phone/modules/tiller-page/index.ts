import { type NativeModule, requireNativeModule, requireNativeView } from "expo"

import type { ComponentType, Ref } from "react"
import type { ViewProps } from "react-native"

type Event<T> = (event: { nativeEvent: T }) => void

/** What the app can ask of a page. It is no bridge: the page sees none of it. */
export type PageRef = {
  /** Goes one step back in the page. False: it has no way back. */
  back(): Promise<boolean>
}

export type PageViewProps = ViewProps & {
  ref?: Ref<PageRef>
  /** The machine. Swift reads its address and its credential itself. */
  runner: string
  /** The path at that machine, from `/`. A new path needs a new `key`. */
  path: string
  /** The word that tells the page that this app shows it. */
  agent: string
  onPlace: Event<{ url: string; canGoBack: boolean }>
  onReady: Event<object>
  onFail: Event<object>
  /** The owner selected a link to another origin. */
  onLink: Event<{ url: string }>
}

declare class TillerPage extends NativeModule {
  /** Removes all that the pages of a machine kept on this phone. */
  clear(runner: string): Promise<void>
}

export const PageView: ComponentType<PageViewProps> =
  requireNativeView("TillerPage")

export default requireNativeModule<TillerPage>("TillerPage")
