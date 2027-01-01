import ActivityKit
import TillerVault
import UIKit

/// The Live Activities on this phone. A machine starts, updates and ends each
/// one through Apple. This code gives the machine the token of the activity, and
/// ends an activity that the machine does not know.
///
/// It is in Swift and not in JavaScript, because Apple starts an activity while
/// the app is closed. iOS then runs the app for a short time in the background.
@MainActor
final class LiveActivities {
  typealias MachineActivity = Activity<MachineActivityAttributes>

  static let shared = LiveActivities()

  /// Tells the JavaScript, when it runs, that Apple gave another start token.
  var onStartToken: (() -> Void)?
  private var startToken: Data?
  private var followed: Set<String> = []
  /// The last token that went to the machine of each activity, and when.
  private var said: [String: (token: String, at: Date)] = [:]

  /// iOS gives a token that did not change only in `pushToStartToken`.
  var start: String? { (startToken ?? MachineActivity.pushToStartToken)?.hex }

  func follow() {
    Task {
      for await token in MachineActivity.pushToStartTokenUpdates {
        startToken = token
        onStartToken?()
      }
    }
    Task {
      for await activity in MachineActivity.activityUpdates { follow(activity) }
    }
    for activity in MachineActivity.activities { follow(activity) }
  }

  private func follow(_ activity: MachineActivity) {
    guard followed.insert(activity.id).inserted else { return }
    saw(activity)
    // One from an earlier run of the app can have a token that its machine did
    // not take then, and iOS can tell only of a new one.
    if activity.pushToken != nil { settle(activity) }
    Task {
      for await _ in activity.pushTokenUpdates { settle(activity) }
    }
    Task {
      for await state in activity.activityStateUpdates where state == .dismissed {
        followed.remove(activity.id)
        // One that this app ended has no record any more.
        Traces.change { $0.seen[activity.attributes.activity]?.isSwiped = true }
        // The owner swiped it away. With no token, the runner sends no update,
        // and starts no new one for the same work.
        inBackground("tiller.live.dismissed") { await Self.sayGone(activity.attributes) }
        return
      }
    }
  }

  /// Compares each activity with its machine.
  func check() {
    for activity in MachineActivity.activities {
      // The phone was locked since its start when the app first saw it, say.
      saw(activity)
      settle(activity)
    }
  }

  private func saw(_ activity: MachineActivity) {
    guard activity.activityState != .dismissed else { return }
    let about = activity.attributes
    Traces.change {
      $0.seen[about.activity] = .init(at: .now, isSwiped: false)
      $0.lost[about.runner] = nil
    }
  }

  /// What this phone knows of an activity that a machine holds open. Times are
  /// in ms. It throws before the first unlock.
  func trace(runner: String, activity: String) throws -> [String: Any?] {
    let traces = try Traces.read()
    let seen = traces.seen[activity]
    return [
      "isHere": MachineActivity.activities.contains {
        $0.attributes == .init(runner: runner, activity: activity) && $0.activityState != .dismissed
      },
      "seenAt": seen?.at.milliseconds,
      "isSwiped": seen?.isSwiped ?? false,
      "isUpdated": seen.map { $0.app != Bundle.main.bundlePath } ?? false,
      "saidLostAt": traces.lost[runner]?.milliseconds,
      "bootedAt": Traces.bootedAt?.milliseconds,
    ]
  }

  private func settle(_ activity: MachineActivity) {
    guard activity.activityState == .active || activity.activityState == .stale else { return }
    inBackground("tiller.live.settle") {
      guard await self.isStray(activity) else { return }
      // This is no swipe. The machine can still hold it, when it is off now.
      Traces.change { $0.seen[activity.attributes.activity] = nil }
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  /// True when its machine does not hold this activity open. The request goes
  /// out after the activity came, so the answer always knows a new one.
  private func isStray(_ activity: MachineActivity) async -> Bool {
    let about = activity.attributes
    // A closed Keychain says nothing about the machines.
    guard let found = try? Vault.find(about.runner) as Vault.Machine?? else { return false }
    guard let machine = found, machine.alerts != false, let door = Door(machine) else { return true }
    for wait in [0, 1, 2, 4, 8] {
      try? await Task.sleep(for: .seconds(wait))
      if Task.isCancelled { return false }
      let reply: Door.Reply
      if let token = activity.pushToken?.hex {
        // At a start of the app, iOS tells of a known token again and the
        // JavaScript checks too. One request says it all.
        if let last = said[activity.id], last.token == token, last.at.timeIntervalSinceNow > -5 { return false }
        said[activity.id] = (token, .now)
        reply = await door.send("PUT", Self.path(about), body: try? JSONEncoder().encode(["token": token]))
      } else {
        reply = await door.send("GET", "/v1/push")
      }
      switch reply {
      case .noAnswer:
        said[activity.id] = nil
        continue
      case .refused: return reply.isSignedOut
      case .ok(let data):
        guard let state = try? JSONDecoder().decode(PushState.self, from: data) else { return false }
        return state.live?.activity != about.activity
      }
    }
    // The next open of the app asks again.
    return false
  }

  private static func sayGone(_ about: MachineActivityAttributes) async {
    guard let door = Vault.machine(about.runner).flatMap({ Door($0) }) else { return }
    for wait in [0, 1, 2, 4, 8] {
      try? await Task.sleep(for: .seconds(wait))
      if Task.isCancelled { return }
      if case .noAnswer = await door.send("DELETE", path(about)) { continue }
      return
    }
  }

  private static func path(_ about: MachineActivityAttributes) -> String {
    // Both ids come from a push, so they get no way to change the path.
    let id = about.activity.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(["-"])) ?? ""
    return "/v1/push/live/\(id)"
  }

  /// The part of `pushStateSchema` that counts here.
  private struct PushState: Decodable {
    struct Live: Decodable { let activity: String? }
    let live: Live?
  }
}

extension Date {
  fileprivate var milliseconds: Double { timeIntervalSince1970 * 1000 }
}

/// iOS stops an app in the background after some seconds. This asks for the time
/// that one request needs.
@MainActor
private func inBackground(_ name: String, _ work: @escaping @MainActor () async -> Void) {
  var time = UIBackgroundTaskIdentifier.invalid
  let running = Task {
    await work()
    UIApplication.shared.endBackgroundTask(time)
  }
  time = UIApplication.shared.beginBackgroundTask(withName: name) { running.cancel() }
}

extension Data {
  fileprivate var hex: String { map { String(format: "%02x", $0) }.joined() }
}

#if DEBUG
  /// The simulator takes no push of a Live Activity. So `bun run dev:phone --live`
  /// sends each one as an alert, and a Debug build that is in front does what iOS
  /// does with it on an iPhone.
  extension LiveActivities {
    func rehearse(_ push: [String: Any]) {
      guard let aps = push["aps"] as? [String: Any] else { return }
      func read<Value: Decodable>(_ key: String) -> Value? {
        aps[key].flatMap { try? JSONSerialization.data(withJSONObject: $0) }
          .flatMap { try? JSONDecoder().decode(Value.self, from: $0) }
      }
      guard let counts: Counts = read("content-state") else { return }
      let content = ActivityContent(
        state: counts, staleDate: (aps["stale-date"] as? Double).map(Date.init(timeIntervalSince1970:)),
        relevanceScore: aps["relevance-score"] as? Double ?? 0)
      if aps["event"] as? String == "start" {
        // iOS starts one only while the app is in front.
        guard let about: MachineActivityAttributes = read("attributes") else { return }
        do {
          _ = try MachineActivity.request(attributes: about, content: content, pushType: .token)
        } catch { NSLog("tiller: no Live Activity started: \(error)") }
        return
      }
      guard let activity = MachineActivity.activities.first(where: { $0.pushToken?.hex == push["token"] as? String })
      else { return }
      let isEnd = aps["event"] as? String == "end"
      // The time to leave the app, because its own island does not show in it.
      let wait = push["after"] as? Double ?? 0
      inBackground("tiller.live.rehearse") {
        try? await Task.sleep(for: .seconds(wait))
        if isEnd { await activity.end(content, dismissalPolicy: .immediate) } else { await activity.update(content) }
      }
    }
  }
#endif
