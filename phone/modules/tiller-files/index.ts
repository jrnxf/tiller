import { requireNativeModule } from "expo"

/** The folder of the databases (`ios/TillerFilesModule.swift`). */
type TillerFiles = {
  /** Makes the folder when it is absent, and gives its path. */
  folder(): string
  /**
   * Deletes a database of the folder with the files that SQLite keeps beside
   * it. A file that is absent is no failure. Close each connection first.
   */
  remove(name: string): void
}

export default requireNativeModule<TillerFiles>("TillerFiles")
