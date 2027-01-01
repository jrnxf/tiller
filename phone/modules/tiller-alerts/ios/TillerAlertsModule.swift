import ExpoModulesCore

public class TillerAlertsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TillerAlerts")
    Events("onAnswer")

    OnCreate { [weak self] in
      AnswerSubscriber.tell = { self?.sendEvent("onAnswer", $0) }
    }
  }
}
