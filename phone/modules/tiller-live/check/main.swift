// Proves that Swift reads what the runner sends, and what a widget says of it.
// `bun scripts/check-live.ts` builds and runs it. It needs a Mac, and no
// simulator.
import Foundation

func check(_ isTrue: Bool, _ what: String) {
  guard !isTrue else { return print("ok    \(what)") }
  print("FAIL  \(what)")
  exit(1)
}

/// What the script says: the machines, as the Keychain holds them, and the
/// counts that the test runner gave to the script itself.
struct Setup: Decodable {
  let machines: [Vault.Machine]
  let counts: Counts
}

/// The test runner has a certificate that nobody signed.
final class TrustAll: NSObject, URLSessionDelegate {
  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge
  ) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
    (.useCredential, challenge.protectionSpace.serverTrust.map(URLCredential.init(trust:)))
  }
}

struct Push: Decodable {
  struct Aps: Decodable {
    let state: Counts
    let type: String?
    let attributes: MachineActivityAttributes?
    enum CodingKeys: String, CodingKey {
      case state = "content-state"
      case type = "attributes-type"
      case attributes
    }
  }
  let aps: Aps
}

// 1. The payloads of the runner.
let pushes = try JSONDecoder().decode(
  [String: Push].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let start = pushes["start"]?.aps
check(start?.type == String(describing: MachineActivityAttributes.self), "iOS finds the type of the attributes")
check(start?.attributes?.runner.count == 36 && start?.attributes?.activity.count == 36, "a start names its machine")
check(start?.state.working == 1 && start?.state.thread == nil, "the counts of a start")
let update = pushes["update"]?.aps.state
check(update?.needsYou == 1 && update?.working == 3 && update?.thread != nil, "the counts of an update")
check(update?.time == Date(timeIntervalSince1970: 1_798_700_060), "the time counts from 1970")
check(pushes["end"]?.aps.state.working == 0, "the counts of an end")

// 2. What a widget says.
let read = Date(timeIntervalSince1970: 1_798_700_000)
func counts(_ needsYou: Int, _ working: Int, _ thread: String? = nil) -> Counts {
  Counts(needsYou: needsYou, working: working, thread: thread, at: 0)
}
func say(_ rows: [(String, Overview.Answer)]) -> String {
  let face = Face(Overview(rows: rows.map { .init(runner: "id-\($0.0)", name: $0.0, answer: $0.1) }, readAt: read))
  let head: String
  switch face.head {
  case .count(let count, let kind, let words): head = "\(kind) \(count) \(words)"
  case .words(let words): head = words
  }
  let time = face.time.map { $0 == read ? "now" : "old" } ?? "no time"
  return [head, face.sub ?? "-", time, face.link.absoluteString].joined(separator: " | ")
}
func check(_ rows: [(String, Overview.Answer)], says: String, _ what: String) {
  let said = say(rows)
  check(said == says, said == says ? what : "\(what): \(said)")
}
let old = Overview.Kept(counts: counts(1, 2, "t"), readAt: read - 3600)
check([], says: "Pair a Mac | - | no time | tiller:///", "no machine")
check(
  [("Studio", .counts(counts(1, 2, "t-1"))), ("Laptop", .counts(counts(0, 1)))],
  says: "needsYou 1 needs you | 3 working | now | tiller://thread/id-Studio/t-1", "one thread needs the owner")
check(
  [("Studio", .counts(counts(1, 0, "a"))), ("Laptop", .counts(counts(1, 0, "b")))],
  says: "needsYou 2 need you | Nothing runs | now | tiller:///", "two threads need the owner")
check(
  [("Studio", .counts(counts(0, 2)))], says: "working 2 working | Nothing needs you | now | tiller:///",
  "threads that only work")
check(
  [("Studio", .counts(counts(0, 0)))], says: "Nothing runs | Nothing needs you | now | tiller:///", "nothing runs")
check(
  [("Studio", .silent(old)), ("Laptop", .counts(counts(0, 1)))],
  says: "working 1 working | No answer: Studio | now | tiller:///", "a sum names the machine that is missing")
check(
  [("Studio", .silent(old))], says: "old 1 needs you | No answer | old | tiller:///", "old counts keep their old time")
check([("Studio", .silent(nil))], says: "No answer | Studio | no time | tiller:///", "a machine with no count at all")
check([("Studio", .signedOut)], says: "Pair again | Studio | no time | tiller:///", "a machine that forgot the phone")
check(threadLink("a", "../machines").absoluteString == "tiller://thread/a/%2E%2E%2Fmachines", "an id stays an id")

let nextDay = read + 24 * 3600
check(hour(read, on: read) != hour(read, on: nextDay), "a time of the day before has its day")

// 3. The read of the machines, from a test runner.
let setup = try JSONDecoder().decode(Setup.self, from: FileHandle.standardInput.readDataToEndOfFile())
let session = URLSession(configuration: .ephemeral, delegate: TrustAll(), delegateQueue: nil)
let began = Date.now
let overview = await Overview.read(
  setup.machines, kept: ["off": old, "forgot": old], session: session, limit: 2)
check(Date.now.timeIntervalSince(began) < 4, "a machine that hangs does not hold the others")
let answers = Dictionary(uniqueKeysWithValues: overview.rows.map { ($0.runner, $0.answer) })
if case .counts(let got)? = answers["on"] {
  check(got.needsYou == setup.counts.needsYou && got.working == setup.counts.working, "the counts of a machine")
  check(got.thread == setup.counts.thread && got.needsYou > 0 && got.working > 0, "the thread that needs the owner")
} else {
  check(false, "a machine that is on answers")
}
if case .silent(.some)? = answers["off"] {} else { check(false, "a machine that is off keeps its old counts") }
if case .silent(nil)? = answers["hangs"] {} else { check(false, "a machine that hangs has no counts") }
if case .signedOut? = answers["forgot"] {} else { check(false, "a machine that forgot this phone says so") }
check(Set(overview.kept.keys) == ["on", "off"], "the old counts of a machine that forgot this phone go away")
let untrusted = await Overview.read(setup.machines.filter { $0.runner == "on" }, kept: [:], limit: 2)
if case .silent(nil)? = untrusted.rows.first?.answer { print("ok    a false certificate gets no credential") } else {
  check(false, "a false certificate gets no credential")
}
