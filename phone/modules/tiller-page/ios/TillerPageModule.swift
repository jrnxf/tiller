import ExpoModulesCore

public class TillerPageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TillerPage")

    AsyncFunction("clear") { (runner: String) in
      await PageStore.clear(runner)
    }

    View(PageView.self) {
      Events("onPlace", "onReady", "onFail", "onLink")

      Prop("runner") { (view: PageView, runner: String) in view.runner = runner }
      Prop("path") { (view: PageView, path: String) in view.path = path }
      Prop("agent") { (view: PageView, agent: String) in view.agent = agent }

      OnViewDidUpdateProps { (view: PageView) in view.open() }

      AsyncFunction("back") { (view: PageView) in view.back() }
    }
  }
}
