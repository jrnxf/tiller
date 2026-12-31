import CryptoKit
import WebKit

/// The cookies and the files of the pages of one machine. Each machine has a
/// store of its own, so no page meets the credential of another machine.
@MainActor
enum PageStore {
  /// The clears that run. A page of the next pairing waits for them.
  private static var clears: [String: Task<Void, Never>] = [:]

  static func of(_ runner: String) -> WKWebsiteDataStore {
    let digest = Array(SHA256.hash(data: Data(runner.utf8)))
    let id = digest.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    return WKWebsiteDataStore(forIdentifier: id)
  }

  /// It takes the data and not the store: iOS keeps a store that a view uses.
  static func clear(_ runner: String) async {
    let last = clears[runner]
    let clear = Task { @MainActor in
      await last?.value
      await of(runner).removeData(
        ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
    clears[runner] = clear
    await clear.value
    if clears[runner] == clear { clears[runner] = nil }
  }

  static func cleared(_ runner: String) async {
    await clears[runner]?.value
  }

  /// The cookie as the runner sets it (`shared/access/session.ts`): for this
  /// host only, and no script of the page can read it.
  static func cookie(_ credential: String, for origin: URL) -> HTTPCookie? {
    guard let host = origin.host() else { return nil }
    return HTTPCookie(properties: [
      .name: "__Host-tiller_session",
      .value: credential,
      .domain: host,
      .path: "/",
      .secure: "TRUE",
      HTTPCookiePropertyKey("HttpOnly"): "TRUE",
      .sameSitePolicy: "strict",
    ])
  }
}
