import Foundation

/// What each machine says now. The widget asks each one, because no machine
/// knows the counts of another. `modules/tiller-live/check` runs this code on a
/// Mac against a test runner.
struct Overview {
  struct Row {
    let runner: String
    let name: String
    let answer: Answer
  }

  enum Answer {
    case counts(Counts)
    /// It did not answer. The counts are old, and only for a machine that
    /// answered before.
    case silent(Kept?)
    /// It does not know this phone any more.
    case signedOut
  }

  /// The last counts of a machine, with the time of the read on this phone.
  struct Kept: Codable {
    let counts: Counts
    let readAt: Date
  }

  let rows: [Row]
  let readAt: Date

  /// iOS gives a widget some 30s for all of its work.
  static let limit: TimeInterval = 8

  static func read(
    _ machines: [Vault.Machine], kept: [String: Kept], session: URLSession = .door, limit: TimeInterval = limit
  ) async -> Overview {
    let answers = await withTaskGroup(of: (String, Answer).self) { group in
      for machine in machines {
        group.addTask { (machine.runner, await ask(machine, kept[machine.runner], session, limit)) }
      }
      return await group.reduce(into: [String: Answer]()) { $0[$1.0] = $1.1 }
    }
    return Overview(
      rows: machines.map { Row(runner: $0.runner, name: $0.name, answer: answers[$0.runner] ?? .silent(nil)) },
      readAt: .now)
  }

  private static func ask(
    _ machine: Vault.Machine, _ kept: Kept?, _ session: URLSession, _ limit: TimeInterval
  ) async -> Answer {
    guard let door = Door(machine, session: session) else { return .signedOut }
    let reply = await door.send("GET", "/v1/counts", limit: limit)
    if reply.isSignedOut { return .signedOut }
    guard case .ok(let data) = reply, let counts = try? JSONDecoder().decode(Counts.self, from: data)
    else { return .silent(kept) }
    return .counts(counts)
  }

  /// What the next read shows for a machine that does not answer then.
  var kept: [String: Kept] {
    rows.reduce(into: [:]) { all, row in
      switch row.answer {
      case .counts(let counts): all[row.runner] = Kept(counts: counts, readAt: readAt)
      case .silent(let old): all[row.runner] = old
      case .signedOut: break
      }
    }
  }
}

/// The one thing that a widget says of all machines.
struct Face {
  enum Kind { case needsYou, working, old }
  enum Head {
    case count(Int, Kind, String)
    case words(String)
  }

  let head: Head
  let sub: String?
  /// When the numbers were read. Nil: there is none.
  let time: Date?
  let link: URL

  static let locked = Face(head: .words("Unlock this phone"), sub: nil, time: nil, link: home)

  init(head: Head, sub: String?, time: Date?, link: URL) {
    self.head = head
    self.sub = sub
    self.time = time
    self.link = link
  }

  init(_ overview: Overview) {
    var now: [(runner: String, counts: Counts)] = []
    var old: [Overview.Kept] = []
    var silent: [String] = []
    var signedOut: [String] = []
    for row in overview.rows {
      switch row.answer {
      case .counts(let counts): now.append((row.runner, counts))
      case .silent(let kept):
        silent.append(row.name)
        if let kept { old.append(kept) }
      case .signedOut: signedOut.append(row.name)
      }
    }
    // A sum with a machine missing says so.
    let missing =
      !silent.isEmpty
      ? "No answer: \(silent.formatted(.list(type: .and, width: .narrow)))"
      : !signedOut.isEmpty ? "Pair again: \(signedOut.formatted(.list(type: .and, width: .narrow)))" : nil

    if overview.rows.isEmpty {
      self = Face(head: .words("Pair a Mac"), sub: nil, time: nil, link: home)
      return
    }
    guard now.isEmpty else {
      let needsYou = now.reduce(0) { $0 + $1.counts.needsYou }
      let working = now.reduce(0) { $0 + $1.counts.working }
      let first = now.first { $0.counts.needsYou > 0 && $0.counts.thread != nil }
      // Of more than one thread, the owner picks in Home.
      let target = needsYou == 1 ? first.map { threadLink($0.runner, $0.counts.thread) } : nil
      let head: Head =
        needsYou > 0
        ? .count(needsYou, .needsYou, needWords(needsYou))
        : working > 0 ? .count(working, .working, "working") : .words("Nothing runs")
      let sub = needsYou > 0 ? (working > 0 ? "\(working) working" : "Nothing runs") : "Nothing needs you"
      self = Face(head: head, sub: missing ?? sub, time: overview.readAt, link: target ?? home)
      return
    }
    guard !silent.isEmpty else {
      self = Face(
        head: .words("Pair again"), sub: signedOut.formatted(.list(type: .and, width: .narrow)), time: nil, link: home)
      return
    }
    let needsYou = old.reduce(0) { $0 + $1.counts.needsYou }
    let working = old.reduce(0) { $0 + $1.counts.working }
    let time = old.map(\.readAt).min()
    if needsYou + working == 0 {
      self = Face(
        head: .words("No answer"), sub: silent.formatted(.list(type: .and, width: .narrow)), time: nil, link: home)
    } else {
      let head: Head = needsYou > 0 ? .count(needsYou, .old, needWords(needsYou)) : .count(working, .old, "working")
      self = Face(head: head, sub: "No answer", time: time, link: home)
    }
  }
}
