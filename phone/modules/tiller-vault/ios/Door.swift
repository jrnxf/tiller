import Foundation

/// The way from Swift to one machine, for what must work while no JavaScript
/// runs. It keeps the rules of `shared/machine/machine-fetch.ts`: the bearer
/// goes only to the origin that it belongs to, and never through a redirect.
///
/// The widget compiles this same file, through a link in `targets/widget`.
public struct Door {
  /// `PROTOCOL_VERSION` of `chat/protocol`. A unit test compares the two.
  static let protocolVersion = "2"

  public enum Reply {
    case ok(Data)
    /// The machine said no. `code` is empty when it is not in the words of tiller.
    case refused(code: String)
    /// A later try can work: no answer, or a fault of the machine or its proxy.
    case noAnswer

    /// That machine does not know this phone any more.
    public var isSignedOut: Bool {
      if case .refused("signin_required") = self { return true }
      return false
    }
  }

  private let origin: String
  private let credential: String
  private let session: URLSession

  /// Nil: that machine does not know this phone any more.
  public init?(_ machine: Vault.Machine, session: URLSession = .door) {
    guard let credential = machine.credential else { return nil }
    self.origin = machine.url
    self.credential = credential
    self.session = session
  }

  public func send(
    _ method: String, _ path: String, body: Data? = nil, limit: TimeInterval = 10
  ) async -> Reply {
    guard let url = URL(string: origin + path), url.scheme == "https" else { return .refused(code: "") }
    var request = URLRequest(url: url, timeoutInterval: limit)
    request.httpMethod = method
    request.setValue("Bearer \(credential)", forHTTPHeaderField: "authorization")
    request.setValue(Self.protocolVersion, forHTTPHeaderField: "protocol-version")
    if let body {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "content-type")
    }
    guard let (data, reply) = try? await session.data(for: request, delegate: NoRedirect()),
      let status = (reply as? HTTPURLResponse)?.statusCode, status < 500
    else { return .noAnswer }
    if status == 200 { return .ok(data) }
    return .refused(code: (try? JSONDecoder().decode(Problem.self, from: data))?.code ?? "")
  }

  private struct Problem: Decodable { let code: String }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

extension URLSession {
  /// It keeps nothing on the disk: no cookie and no cache.
  public static let door: URLSession = {
    let kept = URLSessionConfiguration.ephemeral
    kept.httpShouldSetCookies = false
    kept.httpCookieStorage = nil
    kept.urlCache = nil
    return URLSession(configuration: kept)
  }()
}
