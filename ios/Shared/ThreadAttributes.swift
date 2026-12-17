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
    /// The permission it waits for.
    var ask: Ask?
  }

  struct Ask: Codable, Hashable {
    /// The id of the entry that asks.
    var id: Int
    /// The command or the file, or nothing when it cannot be shown.
    var text: String
    /// Whether `text` is the whole of what Allow would allow.
    var whole: Bool
  }

  let thread: String
  let project: String
  /// When the thread began to work, in seconds since 1970.
  let began: Int
}
