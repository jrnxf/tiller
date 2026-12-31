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
    Function("reloadWidgets") { WidgetCenter.shared.reloadAllTimelines() }
  }
}
