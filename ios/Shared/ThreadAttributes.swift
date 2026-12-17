import ActivityKit

/**
 * The Live Activity of a thread that works (#67): what the host sends it by APNs (host/live.ts), whose names these are.
 * The app gives its tokens to the host, and the widget extension draws it.
 */
struct ThreadAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var title: String
    /// What the thread is doing, or what it waits for.
    var line: String
    /// Whether it waits for its user.
    var waits: Bool
  }

  let thread: String
  let project: String
  /// When the thread began to work, in seconds since 1970.
  let began: Int
}
