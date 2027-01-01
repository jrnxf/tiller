import ExpoModulesCore
import ExpoNotifications
import UserNotifications

/// Follows the activities from each start of the app, also one in the
/// background, where the JavaScript may not run.
public class LiveSubscriber: ExpoAppDelegateSubscriber, NotificationDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    MainActor.assumeIsolated { LiveActivities.shared.follow() }
    #if DEBUG
      NotificationCenterManager.shared.addDelegate(self)
    #endif
    return true
  }

  #if DEBUG
    public func willPresent(
      _ notification: UNNotification, completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) -> Bool {
      if let push = notification.request.content.userInfo["live"] as? [String: Any] {
        Task { @MainActor in LiveActivities.shared.rehearse(push) }
      }
      return false
    }
  #endif
}
