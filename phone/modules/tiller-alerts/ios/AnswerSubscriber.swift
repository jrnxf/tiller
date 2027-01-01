import ExpoModulesCore
import ExpoNotifications
import TillerVault
import UserNotifications
import WidgetKit

/// Sends the answer of an alert from Swift. With the app closed, iOS starts it
/// in the background for a short time, and the JavaScript may not run.
public class AnswerSubscriber: ExpoAppDelegateSubscriber, NotificationDelegate {
  /// Tells the JavaScript, when it runs, what happens to an answer.
  static var tell: (([String: Any]) -> Void)?

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // A locked phone asks for an unlock before the button works.
    let buttons = [("approve", "Approve", "checkmark.circle"), ("deny", "Deny", "xmark")].map {
      UNNotificationAction(
        identifier: $0.0, title: $0.1, options: [.authenticationRequired],
        icon: UNNotificationActionIcon(systemImageName: $0.2))
    }
    let categories = [(AlertCategory.approval, buttons), (AlertCategory.thread, [])].map {
      UNNotificationCategory(
        identifier: $0.0, actions: $0.1, intentIdentifiers: [],
        // The words of an alert while iOS hides its text.
        hiddenPreviewsBodyPlaceholder: "A thread needs you")
    }
    UNUserNotificationCenter.current().setNotificationCategories(Set(categories))
    NotificationCenterManager.shared.addDelegate(self)
    return true
  }

  public func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let choice = response.actionIdentifier
    guard choice == "approve" || choice == "deny" else { return false }
    let alert = response.notification.request.content
    // expo-notifications tells iOS at once that the answer is done, so the
    // request needs time of its own.
    let time = BackgroundTime()
    let work = Task { @MainActor in
      await Self.give(choice, to: alert)
      UIApplication.shared.endBackgroundTask(time.id)
    }
    time.id = UIApplication.shared.beginBackgroundTask(withName: "tiller.answer") { work.cancel() }
    return true
  }

  @MainActor
  private static func give(_ choice: String, to alert: UNNotificationContent) async {
    let runner = alert.userInfo["runner"] as? String ?? ""
    let machine = Vault.machine(runner)
    let isWhole = await showsWhole()
    // The ids come from the box again, and never from the open part of the
    // push. The owner approves only the text that is in that same box.
    guard let machine, let door = Door(machine),
      let box = AlertBox(of: alert.userInfo, key: machine.alertKey),
      let (thread, approval) = box.asks, box.body == alert.body,
      choice == "deny" || isWhole
    else { return await sayNotArrived(alert) }
    let about: [String: Any] = ["runner": runner, "thread": thread, "approval": approval, "answer": choice]
    tell?(about.merging(["state": "sending"]) { $1 })
    let answer = Answer(door: door, runner: runner, thread: thread, approval: approval, choice: choice)
    let isDone = await answer.send()
    tell?(about.merging(["state": isDone ? "sent" : "failed"]) { $1 })
    guard isDone else { return await sayNotArrived(alert) }
    await clear(approval, of: runner, key: machine.alertKey)
    // One thread less needs the owner.
    WidgetCenter.shared.reloadAllTimelines()
  }

  /// The settings can change after the alert came, and only the app reads the
  /// size of the text from a source that Apple promises.
  @MainActor
  private static func showsWhole() async -> Bool {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    return settings.showPreviewsSetting != .never
      && AlertBox.showsWhole(at: UIApplication.shared.preferredContentSizeCategory)
  }

  /// An alert can come twice, and the other one must not ask again.
  private static func clear(_ approval: String, of runner: String, key: String?) async {
    let center = UNUserNotificationCenter.current()
    let old = await center.deliveredNotifications().filter {
      let info = $0.request.content.userInfo
      return info["runner"] as? String == runner && AlertBox(of: info, key: key)?.approval == approval
    }
    center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
  }

  private static func sayNotArrived(_ alert: UNNotificationContent) async {
    let content = UNMutableNotificationContent()
    content.title = alert.title
    content.body = "The answer did not arrive. Open the thread."
    content.sound = .default
    content.categoryIdentifier = AlertCategory.thread
    content.threadIdentifier = alert.threadIdentifier
    content.interruptionLevel = .timeSensitive
    // What a tap opens. `failed`: it shows over its own open thread too.
    content.userInfo = alert.userInfo.filter { ["runner", "thread"].contains($0.key as? String) }
    content.userInfo["failed"] = true
    let id = "not-arrived:\(alert.userInfo["id"] as? String ?? UUID().uuidString)"
    try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
  }

  #if DEBUG
  /// The simulator never starts the extension. So a push of `simctl push` that
  /// holds `"rehearse": <seconds>` comes to the open app, which does the work of
  /// the extension and gives the alert after that time. Then the closed push
  /// goes away, as with the extension.
  public func willPresent(
    _ notification: UNNotification, completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) -> Bool {
    let closed = notification.request.content
    guard let seconds = closed.userInfo["rehearse"] as? Double,
      let content = closed.mutableCopy() as? UNMutableNotificationContent
    else { return false }
    content.userInfo["rehearse"] = nil
    let key = (content.userInfo["runner"] as? String).flatMap(Vault.machine)?.alertKey
    let center = UNUserNotificationCenter.current()
    Task { @MainActor in
      let previews = await center.notificationSettings().showPreviewsSetting
      let opened = AlertBox(of: content.userInfo, key: key)?.content(from: content, previews: previews) ?? content
      let later = UNTimeIntervalNotificationTrigger(timeInterval: max(seconds, 1), repeats: false)
      try? await center.add(
        UNNotificationRequest(identifier: "rehearse-\(UUID().uuidString)", content: opened, trigger: later))
      try? await Task.sleep(for: .seconds(1))
      center.removeDeliveredNotifications(withIdentifiers: [notification.request.identifier])
    }
    return false
  }
  #endif
}

@MainActor
private final class BackgroundTime {
  var id = UIBackgroundTaskIdentifier.invalid
  nonisolated init() {}
}
