import CryptoKit
import Foundation

/// One answer to an approval, from this phone to one machine. It keeps the
/// rules of `shared/machine/machine-fetch.ts`: the bearer goes only to the
/// origin that it belongs to, never through a redirect, and the answer goes
/// only to the runner that the owner paired.
struct Answer {
  /// The origin of the machine, always https.
  let origin: String
  let runner: String
  let credential: String
  let thread: String
  let approval: String
  /// "approve" or "deny".
  let choice: String

  /// `PROTOCOL_VERSION` of `chat/protocol`. A unit test compares the two.
  static let protocolVersion = "2"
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
  func send(in session: URLSession = .answers, limit: Duration = .seconds(10)) async -> Bool {
    let work = Task { await tries(in: session) }
    let clock = Task {
      try await Task.sleep(for: limit)
      work.cancel()
    }
    defer { clock.cancel() }
    return await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
  }

  private enum Outcome { case done, refused, noAnswer }

  private func tries(in session: URLSession) async -> Bool {
    while !Task.isCancelled {
      switch await attempt(in: session) {
      case .done: return true
      case .refused: return false
      case .noAnswer: try? await Task.sleep(for: .seconds(1))
      }
    }
    return false
  }

  private func attempt(in session: URLSession) async -> Outcome {
    guard let info = await ask("/v1/info", in: session) else { return .noAnswer }
    guard info["id"] as? String == runner else { return .refused }
    guard let thread = thread.addingPercentEncoding(withAllowedCharacters: .idCharacters),
      let command = try? JSONSerialization.data(withJSONObject: [
        "id": id, "thread": self.thread, "type": "approval.answer", "approval": approval, "answer": choice,
      ])
    else { return .refused }
    guard let receipt = await ask("/v1/threads/\(thread)/commands", body: command, in: session) else { return .noAnswer }
    if receipt["state"] as? String == "accepted" { return .done }
    let code = (receipt["reason"] as? [String: Any])?["code"] as? String
    return code.map(Self.closed.contains) == true ? .done : .refused
  }

  /// The JSON of an answer. It is empty when the machine refuses, and nil when
  /// a later try can work: no answer, or a fault of the machine or its proxy.
  private func ask(_ path: String, body: Data? = nil, in session: URLSession) async -> [String: Any]? {
    guard let url = URL(string: origin + path), url.scheme == "https" else { return [:] }
    var request = URLRequest(url: url)
    request.setValue("Bearer \(credential)", forHTTPHeaderField: "authorization")
    request.setValue(Self.protocolVersion, forHTTPHeaderField: "protocol-version")
    if let body {
      request.httpMethod = "POST"
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "content-type")
    }
    guard let (data, reply) = try? await session.data(for: request, delegate: NoRedirect()),
      let status = (reply as? HTTPURLResponse)?.statusCode, status < 500
    else { return nil }
    guard status == 200 else { return [:] }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

extension URLSession {
  /// It keeps nothing on the disk: no cookie and no cache.
  static let answers: URLSession = {
    let kept = URLSessionConfiguration.ephemeral
    kept.httpShouldSetCookies = false
    kept.httpCookieStorage = nil
    kept.urlCache = nil
    return URLSession(configuration: kept)
  }()
}

extension CharacterSet {
  /// An id keeps its place in a path: no slash and no dot.
  fileprivate static let idCharacters = CharacterSet(
    charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
}
