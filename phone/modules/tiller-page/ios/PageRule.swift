import Foundation

/// Where an address of a page may go. Only the exact origin of the machine
/// stays in the view, because the view holds the credential of that machine.
struct PageRule {
  enum Place {
    /// The whole view.
    case page
    /// A frame in the page.
    case frame
    /// A new window. The view has one window only.
    case window
  }

  enum Way: Equatable {
    case stay
    /// The browser of the phone. The app checks the scheme (`outside-url.ts`).
    case browser
    case refuse
  }

  private let scheme: String
  private let host: String
  private let port: Int

  /// Nil for an address that is not https.
  init?(origin: URL) {
    guard let parts = Self.parts(origin), parts.0 == "https" else { return nil }
    (scheme, host, port) = parts
  }

  private static func parts(_ url: URL) -> (String, String, Int)? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host()?.lowercased(), !host.isEmpty
    else { return nil }
    return (scheme, host, url.port ?? (scheme == "https" ? 443 : -1))
  }

  func isOwn(_ url: URL) -> Bool {
    guard url.user() == nil, url.password() == nil, let parts = Self.parts(url) else { return false }
    return parts == (scheme, host, port)
  }

  /// `isTap`: the owner selected a link. A page alone opens nothing outside.
  func way(to url: URL, in place: Place, isTap: Bool) -> Way {
    if isOwn(url) { return .stay }
    // A frame with content of the page has no address of its own.
    if place == .frame { return url.scheme == "about" ? .stay : .refuse }
    return isTap ? .browser : .refuse
  }
}
