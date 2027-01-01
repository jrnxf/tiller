import { requireNativeModule } from "expo"

/** The Keychain items of the machines (`ios/Vault.swift`). Each call throws. */
type TillerVault = {
  /** The value of each runner. */
  all(): string[]
  save(runner: string, value: string): void
  remove(runner: string): void
}

export default requireNativeModule<TillerVault>("TillerVault")
