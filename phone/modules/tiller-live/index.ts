import { type NativeModule, requireNativeModule } from "expo"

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
  /** Makes the widgets read the counts again. */
  reloadWidgets(): void
}

export default requireNativeModule<TillerLive>("TillerLive")
