// The notification channel interface (spec 5.12). A caller (an approval, a
// budget stop, a failed run) sends one notification through a channel and
// knows nothing else. Web Push is the first channel. Pushover or APNs join
// by implementing this type, with no change to a caller.

export type Notification = {
  title: string
  body: string
  /** The page that opens on a tap. It can be a path of the UI. */
  url: string
  /**
   * The run that the push is only about, from an agent in code. No channel
   * reads it.
   */
  runId?: string
}

export type NotificationChannel = {
  /** A short name for the log. */
  readonly name: string
  /**
   * Sends the notification. It resolves when the channel has handed it on.
   * It rejects only when the channel could not send at all.
   */
  send(notification: Notification): Promise<void>
}
