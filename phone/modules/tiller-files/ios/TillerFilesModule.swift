import ExpoModulesCore
import Foundation

/// The folder of the saved copy and of the outbox. Neither `expo-sqlite` nor
/// `expo-file-system` can set the two attributes that it needs:
///
/// - It opens after the first unlock, because a sync can run on a locked
///   phone. A new file takes the protection of its folder, so the `-wal` and
///   `-shm` files that SQLite makes have it too.
/// - It is in no backup. The text of the threads stays on this phone, and a
///   message that waits must not go a second time from a restored phone.
public class TillerFilesModule: Module {
  private static let beside = ["", "-wal", "-shm", "-journal"]

  private static func folder() throws -> URL {
    let files = FileManager.default
    var folder = try files.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent("tiller", isDirectory: true)
    let protection: [FileAttributeKey: Any] = [
      .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
    ]
    try files.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: protection)
    try files.setAttributes(protection, ofItemAtPath: folder.path)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    return folder
  }

  public func definition() -> ModuleDefinition {
    Name("TillerFiles")

    Function("folder") { () -> String in
      try Self.folder().path
    }
    Function("remove") { (name: String) in
      let folder = try Self.folder()
      for end in Self.beside {
        do {
          try FileManager.default.removeItem(at: folder.appendingPathComponent(name + end))
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
          continue
        }
      }
    }
  }
}
