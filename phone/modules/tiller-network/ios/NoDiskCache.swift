import ExpoModulesCore

/// Keeps each answer of a machine off the disk. The runner lets a browser keep
/// an attachment and a repository icon for a long time, and expo/fetch on iOS
/// ignores `cache: "no-store"`. So such a file would stay on the phone after
/// the owner removes the machine. Each session of the app takes this cache:
/// the one of expo/fetch and the one of the images of React Native.
public class NoDiskCache: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    URLCache.shared = URLCache(memoryCapacity: 16 << 20, diskCapacity: 0)
    return true
  }
}
