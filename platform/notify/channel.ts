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
   * The run that the push is only about. A device that has this run in view
   * gets no push (watchers.ts). A push about more than one run, the budget or
   * a ticket list names none.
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

export type WatchReport = {
  /** The push endpoint of the device that shows the page. */
  endpoint: string
  /** The run in view, or null when the page shows none now. */
  runId: string | null
  /**
   * The order of the reports of one page. Two reports can arrive out of
   * order, and an older one must not undo a newer one.
   */
  seq: number
  /** The page load that sent it. Each page counts its own `seq`. */
  page: string
}

export type RunWatchers = {
  report(report: WatchReport): void
  /** True while the device of this endpoint reports this run in view. */
  watched(endpoint: string, runId: string): boolean
}
