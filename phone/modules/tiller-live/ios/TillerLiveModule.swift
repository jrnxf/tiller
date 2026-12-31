import ActivityKit
import ExpoModulesCore
import WidgetKit

public class TillerLiveModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TillerLive")
    Events("onStartToken")

    OnCreate { [weak self] in
      Task { @MainActor in
        LiveActivities.shared.onStartToken = { self?.sendEvent("onStartToken") }
      }
    }

    AsyncFunction("start") { () -> [String: Any?] in
      [
        "isOn": ActivityAuthorizationInfo().areActivitiesEnabled,
        "token": await LiveActivities.shared.start,
      ]
    }
    AsyncFunction("check") { await LiveActivities.shared.check() }
    AsyncFunction("trace") { (runner: String, activity: String) in
      try await LiveActivities.shared.trace(runner: runner, activity: activity)
    }
    AsyncFunction("noteSwiped") { (activity: String) in
      await MainActor.run { Traces.change { $0.seen[activity]?.isSwiped = true } }
    }
    AsyncFunction("noteLost") { (runner: String) in
      await MainActor.run { Traces.change { $0.lost[runner] = .now } }
    }
    Function("reloadWidgets") { WidgetCenter.shared.reloadAllTimelines() }
  }
}
