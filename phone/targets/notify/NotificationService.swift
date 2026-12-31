import UserNotifications

/// iOS starts it for each push, before the alert shows. An alert that does not
/// open keeps the words of the push, "A thread needs you", with no button.
final class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var closed = UNNotificationContent()

  override func didReceive(
    _ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void
  ) {
    deliver = handler
    closed = request.content
    let info = request.content.userInfo
    let machine = (info["runner"] as? String).flatMap(Vault.machine)
    let box = AlertBox(of: info, key: machine?.alertKey)
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { [self] settings in
      let opened = box?.content(from: request.content, previews: settings.showPreviewsSetting)
      // Apple can bring an alert twice. The new one takes the place of the old.
      center.getDeliveredNotifications { [self] shown in
        let same = shown.filter {
          $0.request.identifier != request.identifier
            && $0.request.content.userInfo["id"] as? String == info["id"] as? String
        }
        center.removeDeliveredNotifications(withIdentifiers: same.map(\.request.identifier))
        finish(with: opened ?? closed)
      }
    }
  }

  override func serviceExtensionTimeWillExpire() { finish(with: closed) }

  private func finish(with content: UNNotificationContent) {
    deliver?(content)
    deliver = nil
  }
}
