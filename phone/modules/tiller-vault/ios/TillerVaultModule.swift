import ExpoModulesCore

public class TillerVaultModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TillerVault")

    Function("all") { () -> [String] in
      try Vault.all().map { String(decoding: $0, as: UTF8.self) }
    }
    Function("save") { (runner: String, value: String) in
      try Vault.save(runner, Data(value.utf8))
    }
    Function("remove") { (runner: String) in
      try Vault.remove(runner)
    }
  }
}
