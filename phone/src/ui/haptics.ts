// The taps that the owner feels. Each one stands for an answer of the app, and
// a press by itself gives none.
import {
  ImpactFeedbackStyle,
  impactAsync,
  NotificationFeedbackType,
  notificationAsync,
  selectionAsync,
} from "expo-haptics"

const feedback = {
  /** A thing is done, such as a pairing. */
  done: () => notificationAsync(NotificationFeedbackType.Success),
  /** It did not work, and the screen says why. */
  failed: () => notificationAsync(NotificationFeedbackType.Error),
  /** A part snaps into its place. */
  snap: () => impactAsync(ImpactFeedbackStyle.Light),
  /** A swipe went far enough to act. */
  act: () => impactAsync(ImpactFeedbackStyle.Medium),
  /** A choice moved to another value. */
  pick: () => selectionAsync(),
}

export function haptic(kind: keyof typeof feedback): void {
  // A phone with no such motor refuses, and nothing depends on it.
  void feedback[kind]().catch(() => undefined)
}
