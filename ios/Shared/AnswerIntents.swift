import ActivityKit
import AppIntents

/**
 * The buttons of a Live Activity whose thread waits for a permission. iOS runs them in the app, which tells the host
 * (`Notifications.answer`). Allow wants the phone unlocked, as in a notification; a Decline runs nothing, and does not.
 */
struct AllowIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Allow"
  static let isDiscoverable = false
  static let authenticationPolicy = IntentAuthenticationPolicy.requiresLocalDeviceAuthentication
  static let allowedExecutionTargets = IntentExecutionTargets.main

  @Parameter(title: "Thread") var thread: String
  @Parameter(title: "Permission") var permission: Int

  init() {}
  init(thread: String, permission: Int) { (self.thread, self.permission) = (thread, permission) }

  @MainActor
  func perform() async throws -> some IntentResult {
    await Decide.send!(thread, permission, "once")
    return .result()
  }
}

struct DeclineIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Decline"
  static let isDiscoverable = false
  static let authenticationPolicy = IntentAuthenticationPolicy.alwaysAllowed
  static let allowedExecutionTargets = IntentExecutionTargets.main

  @Parameter(title: "Thread") var thread: String
  @Parameter(title: "Permission") var permission: Int

  init() {}
  init(thread: String, permission: Int) { (self.thread, self.permission) = (thread, permission) }

  @MainActor
  func perform() async throws -> some IntentResult {
    await Decide.send!(thread, permission, "decline")
    return .result()
  }
}

/** How a button's decision of a thread's permission reaches the host: set by the app as it starts, where iOS runs them. */
@MainActor
enum Decide {
  static var send: ((_ thread: String, _ permission: Int, _ decision: String) async -> Void)?
}
