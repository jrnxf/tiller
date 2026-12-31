import Foundation

/// What this phone remembers of its Live Activities: ids and times only. With
/// it, `src/machines/lost-activity.ts` tells a swipe from an activity that went
/// away with no word.
///
/// It is a file and not the Keychain, because it must go when the owner deletes
/// the app: a new install then knows that it lost what the machine still holds.
/// It is not in `UserDefaults` either. Those look empty before the first unlock,
/// and a phone that cannot read must not say that it lost something.
struct Traces: Codable {
  struct Seen: Codable {
    /// When the app last saw it.
    var at: Date
    /// The owner took it away, or nothing else explains its absence.
    var isSwiped: Bool
    /// Where the app was then. Each install and each update gives it another
    /// place, and takes its activities away.
    var app = Bundle.main.bundlePath
  }

  /// By the id of the activity.
  var seen: [String: Seen] = [:]
  /// When a machine last heard that its activity is lost, by its runner. It goes
  /// when an activity of that machine comes.
  var lost: [String: Date] = [:]

  /// iOS shows an activity for 12h at the most.
  private static let keep: TimeInterval = 24 * 3600

  /// It throws before the first unlock.
  static func read() throws -> Traces {
    do {
      return try JSONDecoder().decode(Traces.self, from: Data(contentsOf: file()))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      return Traces()
    } catch is DecodingError {
      return Traces()
    }
  }

  /// Nothing changes while the file cannot be read.
  static func change(_ edit: (inout Traces) -> Void) {
    do {
      var traces = try read()
      edit(&traces)
      traces.seen = traces.seen.filter { $0.value.at.timeIntervalSinceNow > -keep }
      var file = try Self.file()
      try JSONEncoder().encode(traces).write(
        to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      // A phone that a backup made has none of these activities.
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try file.setResourceValues(values)
    } catch { NSLog("tiller: the record of the Live Activities did not change: \(error)") }
  }

  private static func file() throws -> URL {
    try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent("live-activities.json")
  }

  /// When the phone started, by its present clock. Nil: iOS does not say. The
  /// time since the start in `ProcessInfo` leaves out the sleep of the phone.
  static var bootedAt: Date? {
    var time = timeval()
    var size = MemoryLayout<timeval>.stride
    guard sysctlbyname("kern.boottime", &time, &size, nil, 0) == 0, time.tv_sec > 0 else { return nil }
    return Date(timeIntervalSince1970: TimeInterval(time.tv_sec))
  }
}
