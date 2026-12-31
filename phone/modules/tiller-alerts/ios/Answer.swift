import CryptoKit
import Foundation
import TillerVault

/// One answer to an approval, from this phone to one machine. It goes only to
/// the runner that the owner paired.
struct Answer {
  let door: Door
  let runner: String
  let thread: String
  let approval: String
  /// "approve" or "deny".
  let choice: String

  /// Nothing waits for this answer any more: the approval has another one, or
  /// its turn is over. An old alert can still ask.
  static let closed: Set<String> = ["approval_answered", "approval_unknown", "turn_ended"]

  /// The same answer has the same id each time, so the runner counts it once.
  var id: String {
    let seed = [runner, thread, approval, choice].joined(separator: "\n")
    var bytes = Array(SHA256.hash(data: Data(seed.utf8)).prefix(16))
    bytes[6] = bytes[6] & 0x0f | 0x80
    bytes[8] = bytes[8] & 0x3f | 0x80
    return bytes.withUnsafeBytes { NSUUID(uuidBytes: $0.baseAddress).uuidString.lowercased() }
  }

  /// True when the approval has its answer. A machine that is not there yet
  /// gets another try: a phone that wakes up needs a moment for its network.
  func send(limit: Duration = .seconds(10)) async -> Bool {
    let work = Task { await tries() }
    let clock = Task {
      try await Task.sleep(for: limit)
      work.cancel()
    }
    defer { clock.cancel() }
    return await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
  }

  private enum Outcome { case done, refused, noAnswer }

  private func tries() async -> Bool {
    while !Task.isCancelled {
      switch await attempt() {
      case .done: return true
      case .refused: return false
      case .noAnswer: try? await Task.sleep(for: .seconds(1))
      }
    }
    return false
  }

  private func attempt() async -> Outcome {
    guard let info = await ask("/v1/info") else { return .noAnswer }
    guard info["id"] as? String == runner else { return .refused }
    guard let thread = thread.addingPercentEncoding(withAllowedCharacters: .idCharacters),
      let command = try? JSONSerialization.data(withJSONObject: [
        "id": id, "thread": self.thread, "type": "approval.answer", "approval": approval, "answer": choice,
      ])
    else { return .refused }
    guard let receipt = await ask("/v1/threads/\(thread)/commands", body: command) else { return .noAnswer }
    if receipt["state"] as? String == "accepted" { return .done }
    let code = (receipt["reason"] as? [String: Any])?["code"] as? String
    return code.map(Self.closed.contains) == true ? .done : .refused
  }

  /// The JSON of an answer. It is empty when the machine refuses, and nil when
  /// a later try can work: no answer, or a fault of the machine or its proxy.
  private func ask(_ path: String, body: Data? = nil) async -> [String: Any]? {
    switch await door.send(body == nil ? "GET" : "POST", path, body: body) {
    case .noAnswer: return nil
    case .refused: return [:]
    case .ok(let data): return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
  }
}

extension CharacterSet {
  /// An id keeps its place in a path: no slash and no dot.
  fileprivate static let idCharacters = CharacterSet(
    charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
}
