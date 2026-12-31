import Foundation
import Security

/// The machines of this phone in the Keychain: one item for each runner, with
/// a JSON value that the app writes. This file is the only source of the
/// format. The extensions compile this same file, through a link in
/// `targets/notify` and `targets/widget`. The other modules import it.
///
/// An item opens after the first unlock, because an answer to an alert comes
/// from a locked phone. It stays on this device: no backup and no other
/// device gets it. It goes to the first group of the entitlement
/// `keychain-access-groups`, which the extensions share.
public enum Vault {
  /// The part of a machine that the Swift code reads. The whole record is in
  /// `src/machines/store.ts`.
  public struct Machine: Decodable {
    /// The id of its runner.
    public let runner: String
    public let name: String
    /// Its origin, always https.
    public let url: String
    /// Nil: that machine does not know this phone any more.
    public let credential: String?
    /// The key of the box of an alert, in base64url. Nil: it sends no alert.
    public let alertKey: String?
    /// The switch of its alerts, which also covers its Live Activity. Nil: on.
    public let alerts: Bool?
  }

  static let service = "tiller.machine"

  struct Failure: Error, CustomStringConvertible {
    let status: OSStatus
    var description: String {
      "The Keychain answered \(status): \(SecCopyErrorMessageString(status, nil) as String? ?? "unknown")"
    }
  }

  private static func query(_ runner: String?) -> [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
    ]
    if let runner { query[kSecAttrAccount as String] = runner }
    return query
  }

  /// Writes the item of a runner. An item that is there keeps its value when
  /// the write fails.
  static func save(_ runner: String, _ value: Data) throws {
    let kept: [String: Any] = [
      kSecValueData as String: value,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(query(runner) as CFDictionary, kept as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query(runner).merging(kept) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw Failure(status: status) }
  }

  /// The value of each runner. It throws while the Keychain is closed, so a
  /// caller never takes a locked phone for one with no machines.
  static func all() throws -> [Data] {
    var query = query(nil)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitAll
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let values = found as? [Data] else { throw Failure(status: status) }
    return values
  }

  static func read(_ runner: String) throws -> Data? {
    var query = query(runner)
    query[kSecReturnData as String] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw Failure(status: status) }
    return found as? Data
  }

  /// Each machine, in the order of its name. An item of another build is none.
  /// It throws while the Keychain is closed.
  public static func machines() throws -> [Machine] {
    try all().compactMap { try? JSONDecoder().decode(Machine.self, from: $0) }
      .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
  }

  /// Nil: this phone has no such machine. It throws while the Keychain is
  /// closed, before the first unlock.
  public static func find(_ runner: String) throws -> Machine? {
    try read(runner).map { try JSONDecoder().decode(Machine.self, from: $0) }
  }

  /// Nil also while the Keychain is closed.
  public static func machine(_ runner: String) -> Machine? { try? find(runner) }

  static func remove(_ runner: String) throws {
    let status = SecItemDelete(query(runner) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
  }
}
