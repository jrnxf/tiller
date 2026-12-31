import CryptoKit
import Foundation
import UserNotifications

#if canImport(UIKit)
  import UIKit
#endif

/// The words of an alert. Apple carries them in a box that only this phone
/// opens. The runner makes the box in `shared/notify/apple-push.ts`, and
/// `check/main.swift` opens the fixture of that file.
///
/// This file is in the app and, through a link in `targets/notify`, in the
/// extension. So it does not read the Keychain: the caller gives the key.
struct AlertBox: Decodable {
  let title: String
  let subtitle: String
  let body: String
  /// The thread that a tap opens.
  let thread: String?
  /// "approval", "question", "failed", "done", or a word of a newer runner.
  let kind: String?
  let approval: String?
  /// The body is the whole of what an approve allows.
  let answerable: Bool

  /// Nil when the key does not open it, or the box is of another alert.
  init?(of info: [AnyHashable: Any], key: String?) {
    guard let id = info["id"] as? String,
      let box = (info["box"] as? String).flatMap(bytes),
      let key = key.flatMap(bytes), key.count == 32,
      let sealed = try? AES.GCM.SealedBox(combined: box),
      let text = try? AES.GCM.open(sealed, using: SymmetricKey(data: key), authenticating: Data(id.utf8)),
      let opened = try? JSONDecoder().decode(AlertBox.self, from: text)
    else { return nil }
    self = opened
  }

  /// The approval that a button of this alert answers. Nil: it has no button.
  var asks: (thread: String, approval: String)? {
    guard answerable, kind == "approval", let thread, let approval else { return nil }
    return (thread, approval)
  }

  /// At the accessibility sizes of text, iOS cuts the end of a long command,
  /// also in the opened alert. So the owner answers in the app.
  static var showsWhole: Bool {
    #if canImport(UIKit)
      !UITraitCollection.current.preferredContentSizeCategory.isAccessibilityCategory
    #else
      true
    #endif
  }

  /// The alert with its words. Its buttons come only here, so an alert that
  /// stays closed has none.
  func content(from closed: UNNotificationContent) -> UNNotificationContent {
    guard let content = closed.mutableCopy() as? UNMutableNotificationContent else { return closed }
    content.title = title
    content.subtitle = subtitle
    content.body = body
    content.categoryIdentifier = asks != nil && Self.showsWhole ? AlertCategory.approval : AlertCategory.thread
    if let thread {
      content.threadIdentifier = thread
      content.userInfo["thread"] = thread
    }
    // The agent waits for the owner, so a Focus lets it through.
    if kind == "approval" || kind == "question" { content.interruptionLevel = .timeSensitive }
    return content
  }
}

/// The app registers both at its start (AnswerSubscriber.swift).
enum AlertCategory {
  static let approval = "approval"
  static let thread = "thread"
}

/// Bytes in base64url with no padding.
private func bytes(_ text: String) -> Data? {
  let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  return Data(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))
}
