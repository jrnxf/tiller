import { type NativeModule, requireNativeModule } from "expo"

import type { ActivityTrace } from "../../src/machines/lost-activity"

type LiveEvents = { onStartToken: () => void }

/** The Live Activity and the widget (`ios/LiveActivities.swift`). */
declare class TillerLive extends NativeModule<LiveEvents> {
  /**
   * The token that lets a machine start an activity, in hex. `isOn` is false
   * when the owner turned Live Activities off in Settings. A token that is null
   * comes later, with the event `onStartToken`.
   */
  start(): Promise<{ isOn: boolean; token: string | null }>
  /** Ends each activity that its machine does not hold open. */
  check(): Promise<void>
  /** What this phone knows of an activity. It rejects before the first unlock. */
  trace(runner: string, activity: string): Promise<ActivityTrace>
  /** Nothing but a swipe explains why this activity is not here. */
  noteSwiped(activity: string): Promise<void>
  /** The machine heard that its activity is lost. */
  noteLost(runner: string): Promise<void>
  /** Makes the widgets read the counts again. */
  reloadWidgets(): void
}

export default requireNativeModule<TillerLive>("TillerLive")
