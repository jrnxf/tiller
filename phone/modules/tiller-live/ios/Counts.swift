import Foundation
#if os(iOS)
  import ActivityKit
#endif

/// The counts of one machine: the content of a Live Activity, and the answer of
/// `GET /v1/counts`. The runner makes both in `shared/notify/live-push.ts`, and
/// `check/main.swift` reads the fixture of that file.
///
/// The widget compiles this same file, through a link in `targets/widget`.
struct Counts: Codable, Hashable {
  let needsYou: Int
  let working: Int
  /// The thread that needs the owner first. Absent when none does.
  let thread: String?
  /// When they were true, in seconds since 1970. It is a number and no `Date`,
  /// because Swift counts a `Date` in JSON from 2001.
  let at: Int

  var time: Date { Date(timeIntervalSince1970: TimeInterval(at)) }
}

/// What a Live Activity is about. Apple can read both, so they are ids only, and
/// the name of the machine comes from the Keychain.
///
/// iOS finds the view of a push by the name of this type, so it is a part of the
/// protocol: `LIVE_ATTRIBUTES_TYPE` of the runner.
struct MachineActivityAttributes: Codable, Hashable {
  typealias ContentState = Counts

  let runner: String
  /// The id that the runner gave this activity.
  let activity: String
}

#if os(iOS)
  extension MachineActivityAttributes: ActivityAttributes {}
#endif
