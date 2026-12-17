// The iOS app: slk's page from the host in a WKWebView that covers the whole window, so
// that the page keeps what matters inside the safe areas itself. Where iOS gives a side inset of 76 pt or more, the
// Duo's status column, the app draws its native vertical rail ordered per Apple's Designing for iPhone Duo HIG:
// primary navigation under the clock (Back or Threads sidebar toggle), and at the foot, by the thumb, the prioritized
// action capsule (Review changes, New thread, and `…` overflow), hiding cleanly while the on-screen keyboard is up
// (#62, #73, #85). Where the inset is at the top instead, the Duo held upright, the same rail lies left of the clock (#57).
// Links that leave the host open over the page (#82). Notifications are APNs (docs/architecture.md).
import ActivityKit
import Network
import SafariServices
import SwiftUI
import UserNotifications
import WebKit

@main
struct SlkApp: App {
  @UIApplicationDelegateAdaptor(Notifications.self) private var notifications
  @State private var shell = Shell.shared

  var body: some Scene {
    WindowGroup {
      GeometryReader { geometry in
        let insets = geometry.safeAreaInsets
        let side: Shell.Side? =
          insets.trailing >= 76 ? .right : insets.leading >= 76 ? .left : insets.top >= 76 ? .top : nil
        // The reader keeps the safe areas, to measure them; what it holds covers the whole window, the rail in the inset.
        ZStack(alignment: side == .right ? .topTrailing : .topLeading) {
          Page(shell: shell)
          if let why = shell.unreachable { Unreachable(shell: shell, why: why) }
          if let side {
            Rail(shell: shell, side: side, insets: insets)
          }
        }
        .ignoresSafeArea()
        .onChange(of: side, initial: true) { shell.side = side }
      }
      // The status bar, the rail and what is shown without the page; `nil` follows iOS.
      .preferredColorScheme(shell.appearance == "dark" ? .dark : shell.appearance == "light" ? .light : nil)
      .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
        LiveActivities.shared.give()
      }
      // A tap on a Live Activity: `slk:///thread/<id>` (ios/Widgets).
      .onOpenURL { url in
        if url.pathComponents.count == 3, url.pathComponents[1] == "thread" { shell.open(thread: url.pathComponents[2]) }
      }
      // The insets are the device's alone: the rail's foot does not move with the keyboard.
      .ignoresSafeArea(.keyboard)
    }
  }
}

/** The web view, what the page tells the rail, keyboard visibility, and the rail's side. */
@MainActor @Observable
final class Shell {
  static let shared = Shell()
  enum Side: String { case left, right, top }
  nonisolated static let host = URL(string: Bundle.main.object(forInfoDictionaryKey: "SLKHost") as! String)!
  /// `-SLKLink <link>` at launch (the simulator, Xcode) opens the sign-in link instead of the host.
  static let start = UserDefaults.standard.string(forKey: "SLKLink").flatMap(URL.init(string:)) ?? host

  let webView: WKWebView
  private let links = Links()
  private let messages = Messages()
  /// Rail state mirrored from web/rail.ts.
  var sub = false
  var panes = false
  var hubOpen = false
  var changesOpen = false
  var hasThread = false
  var hasDiffs = false
  var moreOpen = false
  var needsYou = 0
  var unread = 0
  /// The appearance chosen in the page, "system", "light" or "dark": kept, for a launch before the page is there.
  var appearance = UserDefaults.standard.string(forKey: "appearance") {
    didSet { if appearance != oldValue { UserDefaults.standard.set(appearance, forKey: "appearance") } }
  }
  /// True while the on-screen keyboard is up: hides the vertical rail to prevent clipping (#62) and keeps upright Duo in mobile frame.
  var keyboard = false {
    didSet { if keyboard != oldValue { tellPage() } }
  }
  /// iOS Dynamic Type body scale relative to the 17 pt default, clamped so layouts never clip (#83).
  private static func currentTypeScale() -> Double {
    let raw = Double(UIFont.preferredFont(forTextStyle: .body).pointSize) / 17.0
    let clamped = min(max(raw, 0.88), 1.35)
    return (clamped * 1000).rounded() / 1000
  }
  var typeScale: Double = Shell.currentTypeScale() {
    didSet { if typeScale != oldValue { tellPage() } }
  }
  /// Why the page could not be loaded, while it could not: the app shows that, not a blank web view (#63).
  var unreachable: String?
  @ObservationIgnored private let network = NWPathMonitor()
  @ObservationIgnored private var retrying: Timer?
  @ObservationIgnored private var observers: [NSObjectProtocol] = []
  var side: Side? {
    didSet { if side != oldValue { tellPage() } }
  }
  /// The device token for APNs, in hex, once iOS has given it.
  private var apnsToken: String?
  #if DEBUG
    static let apnsEnvironment = "sandbox"
  #else
    static let apnsEnvironment = "production"
  #endif

  init() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .default()
    configuration.allowsInlineMediaPlayback = true
    // The build's number is when it was made (build.sh): Settings say from it when the build expires (#65).
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as! String
    configuration.applicationNameForUserAgent = "slkapp/\(build)"
    configuration.userContentController.add(messages, name: "slk")
    webView = WebView(frame: .zero, configuration: configuration)
    webView.navigationDelegate = links
    webView.uiDelegate = links
    // The page lays itself out under the bars with `viewport-fit=cover`; the scroll view must not inset it again, nor
    // bounce the whole window.
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.scrollView.bounces = false
    webView.isInspectable = true
    webView.isOpaque = false
    messages.shell = self
    links.shell = self
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] note in
        let height = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height ?? 0
        guard height >= 140 else { return }
        MainActor.assumeIsolated { self?.keyboard = true }
      }
    )
    observers.append(
      center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.keyboard = false }
      }
    )
    observers.append(
      center.addObserver(forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.typeScale = Shell.currentTypeScale() }
      }
    )
    // Install initial WKUserScript (including Dynamic Type scale) before the first navigation starts.
    tellPage()
    webView.load(URLRequest(url: Self.start))
    // Back on a network, or every 15 s meanwhile: try again by itself.
    network.pathUpdateHandler = { path in
      if path.status == .satisfied { Task { @MainActor in Shell.shared.retryIfUnreachable() } }
    }
    network.start(queue: .main)
  }

  /// The page did not load: say why, in the words of what is likely wrong, and keep trying.
  func failed(_ error: Error) {
    let code = (error as NSError).code
    if (error as NSError).domain == NSURLErrorDomain, code == NSURLErrorCancelled { return }
    switch code {
    case NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorDataNotAllowed:
      unreachable = "This iPhone is offline."
    case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
      unreachable = "\(Self.host.host() ?? "The Mac") is not found. Is Tailscale on?"
    default:
      unreachable = "slk on \(Self.host.host() ?? "the Mac") does not answer. Is the Mac awake and slk running?"
    }
    retrying?.invalidate()
    retrying = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in
      Task { @MainActor in Shell.shared.retryIfUnreachable() }
    }
  }

  func loaded() {
    unreachable = nil
    retrying?.invalidate()
    retrying = nil
  }

  func retryIfUnreachable() {
    if unreachable != nil { retry() }
  }

  func retry() {
    webView.load(URLRequest(url: webView.url ?? Self.start))
  }

  /// What the page is to know: the rail's side, keyboard state, Dynamic Type scale, and the device token.
  func tellPage() {
    var state: [String: Any] = [
      "rail": side?.rawValue ?? NSNull(),
      "keyboard": keyboard,
      "typeScale": typeScale,
    ]
    if let apnsToken {
      state["apnsToken"] = apnsToken
      state["apnsEnvironment"] = Self.apnsEnvironment
    }
    guard let data = try? JSONSerialization.data(withJSONObject: state), let json = String(data: data, encoding: .utf8)
    else { return }
    let controller = webView.configuration.userContentController
    controller.removeAllUserScripts()
    controller.addUserScript(
      WKUserScript(
        source:
          "const s=Object.assign(window.slkAppState??={},\(json));document.documentElement?.style.setProperty('--type-scale',String(s.typeScale));",
        injectionTime: .atDocumentStart,
        forMainFrameOnly: true))
    var now =
      "{ const state = \(json); window.slkApp?.railSide?.(state.rail); window.slkApp?.keyboard?.(state.keyboard); window.slkApp?.typeScale?.(state.typeScale);"
    if apnsToken != nil { now += " window.slkApp?.apnsToken?.(state.apnsToken, state.apnsEnvironment);" }
    webView.evaluateJavaScript(now + " }")
  }

  func apns(_ token: Data) {
    apnsToken = token.map { String(format: "%02x", $0) }.joined()
    tellPage()
  }

  /// Opens a thread the host named in a notification.
  func open(thread: String) {
    guard thread.range(of: "^[A-Za-z0-9_-]{1,100}$", options: .regularExpression) != nil else { return }
    // Not under a link's page (Links).
    links.page?.dismiss(animated: true)
    webView.load(URLRequest(url: Self.host.appending(path: "thread/\(thread)")))
  }

  /// What a button of the rail asks the page for: "back", "menu", "changes", "new", "more", or "close".
  func ask(_ action: String) {
    webView.evaluateJavaScript("window.slkApp?.railAction?.(\"\(action)\")")
  }

  func told(_ body: Any) {
    guard let message = body as? [String: Any], let rail = message["rail"] as? [String: Any] else { return }
    sub = rail["sub"] as? Bool ?? false
    panes = rail["panes"] as? Bool ?? false
    hubOpen = rail["hubOpen"] as? Bool ?? false
    changesOpen = rail["changesOpen"] as? Bool ?? false
    hasThread = rail["hasThread"] as? Bool ?? false
    hasDiffs = rail["hasDiffs"] as? Bool ?? false
    moreOpen = rail["moreOpen"] as? Bool ?? false
    needsYou = rail["needsYou"] as? Int ?? 0
    unread = rail["unread"] as? Int ?? 0
    appearance = message["appearance"] as? String
  }
}

/** The page's messages (web/rail.ts); a class of its own, which the content controller keeps. */
final class Messages: NSObject, WKScriptMessageHandler {
  weak var shell: Shell?
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    MainActor.assumeIsolated { shell?.told(message.body) }
  }
}

/** The web view without WebKit's form bar (↑ ↓ ✓) over the keyboard, which takes the room of the thread (#86). */
final class WebView: WKWebView {
  override var inputAccessoryView: UIView? { nil }
}

struct Page: UIViewRepresentable {
  let shell: Shell
  func makeUIView(context: Context) -> WKWebView { shell.webView }
  func updateUIView(_ view: WKWebView, context: Context) {}
}

/**
 * The rail in the Duo's status column (Apple Designing for iPhone Duo HIG), or beside the clock when it is upright:
 * Group 1 (navigation circle, under the clock): Back on pushed views, Sidebar toggle on open wide Duo, or Back-to-Threads.
 * Group 2 (unified Liquid Glass capsule, at the foot as the composer, by the thumb): Review changes, New thread, and
 * `…` overflow. The column hides smoothly while the on-screen keyboard is visible (#62).
 */
struct Rail: View {
  let shell: Shell
  let side: Shell.Side
  let insets: EdgeInsets

  private var hidden: Bool { shell.keyboard && side != .top }

  private var inboxDot: Color? {
    shell.needsYou > 0 ? .wait : shell.unread > 0 ? .news : nil
  }

  var body: some View {
    Group {
      if side == .top {
        // Centered on the clock.
        HStack(spacing: 12) {
          navigation
          if !shell.sub {
            HStack(spacing: 2) { actions }
              .padding(.horizontal, 4)
              .frame(height: 49)
              .glassEffect(.regular.interactive(), in: .capsule)
          }
        }
        .padding(.leading, 16)
        .padding(.top, 48.2 - 24.5)
      } else {
        VStack(spacing: 0) {
          navigation
          Spacer()
          if !shell.sub {
            VStack(spacing: 2) { actions }
              .padding(.vertical, 4)
              .frame(width: 49)
              .glassEffect(.regular.interactive(), in: .capsule)
          }
        }
        .padding(side == .right ? .trailing : .leading, 48.2 - 24.5)
        .padding(.top, 173.3)
        .padding(.bottom, insets.bottom + 10)
        .frame(width: side == .right ? insets.trailing : insets.leading, alignment: side == .right ? .trailing : .leading)
      }
    }
    .opacity(hidden ? 0 : 1)
    .allowsHitTesting(!hidden)
    .accessibilityHidden(hidden)
    .animation(.easeOut(duration: 0.16), value: hidden)
  }

  @ViewBuilder private var navigation: some View {
    if shell.sub {
      circleControl("chevron.backward", "Back") { shell.ask("back") }
    } else if shell.panes {
      circleControl("sidebar.left", "Threads", dot: shell.hubOpen ? nil : inboxDot) { shell.ask("menu") }
    } else {
      circleControl("chevron.backward", "Threads", dot: inboxDot) { shell.ask("menu") }
    }
  }

  @ViewBuilder private var actions: some View {
    if shell.hasThread {
      capsuleControl(
        "doc.badge.plus", "Review changes",
        dot: shell.hasDiffs && !shell.changesOpen ? .pass : nil,
        active: shell.changesOpen
      ) { shell.ask("changes") }
    }
    capsuleControl("square.and.pencil", "New thread") { shell.ask("new") }
    capsuleControl("ellipsis", "Actions", active: shell.moreOpen) { shell.ask("more") }
  }

  private func circleControl(_ symbol: String, _ label: String, dot: Color? = nil, run: @escaping () -> Void) -> some View {
    Button(action: run) {
      Image(systemName: symbol)
        .font(.system(size: 19, weight: .medium))
        .frame(width: 49, height: 49)
        .overlay(alignment: .topTrailing) {
          if let dot { Circle().fill(dot).frame(width: 7, height: 7).padding(10) }
        }
    }
    .buttonStyle(.plain)
    .glassEffect(.regular.interactive(), in: .circle)
    .accessibilityLabel(label)
  }

  private func capsuleControl(
    _ symbol: String, _ label: String, dot: Color? = nil, active: Bool = false, run: @escaping () -> Void
  ) -> some View {
    Button(action: run) {
      Image(systemName: symbol)
        .font(.system(size: 18, weight: .medium))
        .frame(width: 44, height: 44)
        .background(active ? Color.primary.opacity(0.09) : Color.clear, in: .circle)
        .overlay(alignment: .topTrailing) {
          if let dot { Circle().fill(dot).frame(width: 7, height: 7).padding(8) }
        }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
  }
}

/** In place of a blank page: what is wrong, where slk was looked for, and Retry. */
struct Unreachable: View {
  let shell: Shell
  let why: String

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: "wifi.exclamationmark").font(.system(size: 34, weight: .regular)).foregroundStyle(.secondary)
      Text("Can't reach slk").font(.title3.weight(.semibold))
      Text(why).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
      Button("Retry") { shell.retry() }.buttonStyle(.glass).padding(.top, 6)
      Text("Trying again by itself.").font(.footnote).foregroundStyle(.tertiary)
    }
    .padding(32)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(uiColor: .systemBackground))
  }
}

extension Color {
  /// The design's --wait, --news, and --pass.
  static let wait = Color(red: 0xd4 / 255, green: 0x8b / 255, blue: 0x32 / 255)
  static let news = Color(red: 0x4e / 255, green: 0x83 / 255, blue: 0xd7 / 255)
  static let pass = Color(red: 0x31 / 255, green: 0x89 / 255, blue: 0x61 / 255)
}

/** Keeps the host's pages in the shell, tells a new page the rail's side, and opens every other link outside it. */
final class Links: NSObject, WKNavigationDelegate, WKUIDelegate {
  weak var shell: Shell?
  /// The web page that is open over the host's, if one is.
  private(set) weak var page: SFSafariViewController?

  /**
   * Opens a link that leaves the host: a web address in the app that claims it, else in Safari's view over the page
   * (#82), and anything else, as `mailto:`, by the system. Settings' links go to Safari itself: a provider's sign-in
   * wants the accounts that are signed in there, and may end on a page that does not load, whose address is copied.
   */
  private func open(_ url: URL, from webView: WKWebView) {
    guard url.scheme == "https" || url.scheme == "http", webView.url?.path() != "/settings" else {
      return UIApplication.shared.open(url)
    }
    UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { [weak self] opened in
      if opened { return }
      let page = SFSafariViewController(url: url)
      webView.window?.rootViewController?.present(page, animated: true)
      self?.page = page
    }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url, action.navigationType == .linkActivated, url.host != Shell.host.host else {
      return decisionHandler(.allow)
    }
    open(url, from: webView)
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    MainActor.assumeIsolated {
      shell?.loaded()
      LiveActivities.shared.give()
      shell?.tellPage()
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    MainActor.assumeIsolated { shell?.failed(error) }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    MainActor.assumeIsolated { shell?.failed(error) }
  }

  // iOS ended the page's process (memory): it would stay blank.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.reload()
  }

  // `target="_blank"`: never a second web view.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url { open(url, from: webView) }
    return nil
  }
}

/**
 * Asks for notifications at launch, gives the device token to the shell, shows them in the app too, opens a tapped one's
 * thread, and answers what a notification asks from its buttons (#66).
 */
final class Notifications: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(
    _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.setNotificationCategories(Self.categories)
    LiveActivities.shared.follow()
    Decide.send = { thread, permission, decision in
      await Self.answer(["thread": thread, "permission": permission, "decision": decision], title: "slk")
    }
    center.requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
      if granted { Task { @MainActor in UIApplication.shared.registerForRemoteNotifications() } }
    }
    return true
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    MainActor.assumeIsolated { Shell.shared.apns(token) }
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    print("slk: no device token for APNs: \(error.localizedDescription)")
  }

  // The host wakes the app when a thread has ended whose Live Activity it may not be able to end (host/live.ts).
  func application(
    _ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any],
    fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    Task {
      await LiveActivities.shared.clear()
      done(.newData)
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    [.banner, .list, .sound, .badge]
  }

  // With a completion handler, which is called on the main thread: that of the `async` form is not, and UIKit then ends
  // the app.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping @Sendable () -> Void
  ) {
    let content = response.notification.request.content
    let (title, action) = (content.title, response.actionIdentifier)
    let (thread, ask) = (content.userInfo["thread"] as? String, content.userInfo["ask"] as? Int)
    let words = (response as? UNTextInputNotificationResponse)?.userText
    Task { @MainActor in
      defer { done() }
      guard let thread else { return }
      guard action != UNNotificationDefaultActionIdentifier, let ask else { return Shell.shared.open(thread: thread) }
      let answer: [String: Any] =
        if action == "once" || action == "decline" {
          ["thread": thread, "permission": ask, "decision": action]
        } else if let words {
          ["thread": thread, "question": ask, "text": words]
        } else {
          ["thread": thread, "question": ask, "option": Int(action)!]
        }
      await Self.answer(answer, title: title)
    }
  }

  /** Gives the host an answer from a notification or a Live Activity. One it does not take is said in a notification. */
  private static func answer(_ answer: [String: Any], title: String) async {
    let said: String
    do {
      guard let problem = try await Host.post("api/answer", answer) else { return }
      said = "Not answered: \(problem)"
    } catch { said = "slk did not confirm the answer: \(error.localizedDescription)" }
    // Said where it was tapped; a tap opens the thread.
    let thread = answer["thread"] as! String
    let failed = UNMutableNotificationContent()
    failed.title = title
    failed.body = said
    failed.userInfo = ["thread": thread]
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "failed-\(thread)", content: failed, trigger: nil))
  }

  /**
   * The buttons of what a notification asks, by the category the host gives it (host/push.ts). What has the agent go on
   * wants the phone unlocked; a Decline runs nothing, and does not.
   */
  private static var categories: Set<UNNotificationCategory> {
    let allow = UNNotificationAction(identifier: "once", title: "Allow", options: .authenticationRequired)
    let decline = UNNotificationAction(identifier: "decline", title: "Decline", options: .destructive)
    let words = UNTextInputNotificationAction(
      identifier: "text", title: "Answer…", options: .authenticationRequired, textInputButtonTitle: "Send",
      textInputPlaceholder: "Your answer")
    let category = { (name: String, actions: [UNNotificationAction]) in
      UNNotificationCategory(identifier: name, actions: actions, intentIdentifiers: [])
    }
    let questions = (2...6).map { count in
      category(
        "question-\(count)",
        (0..<count).map {
          UNNotificationAction(identifier: "\($0)", title: "Choose \($0 + 1)", options: .authenticationRequired)
        } + [words])
    }
    return Set([category("permission", [allow, decline]), category("decline", [decline])] + questions)
  }
}

/** Requests to the host outside the page, which does not run in the background: signed in as the page is. */
@MainActor
enum Host {
  /** Posts a body as JSON. Returns why the host did not take it, if it did not, and throws when it did not answer. */
  static func post(_ path: String, _ body: [String: Any]) async throws -> String? {
    let (data, status) = try await ask("POST", path, JSONSerialization.data(withJSONObject: body))
    switch status {
    case 204: return nil
    case 401: return "slk is not signed in here."
    default: return String(decoding: data, as: UTF8.self)
    }
  }

  /** Asks the host as the page would, signed in with its cookie. Returns the answer and its status. */
  static func ask(_ method: String, _ path: String, _ body: Data? = nil) async throws -> (Data, Int) {
    var request = URLRequest(url: Shell.host.appending(path: path), timeoutInterval: 20)
    request.httpMethod = method
    request.httpBody = body
    let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
    request.httpShouldHandleCookies = false
    request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(
      with: cookies.filter { $0.domain == Shell.host.host() })
    let (data, response) = try await URLSession.shared.data(for: request, delegate: NoRedirects())
    return (data, (response as! HTTPURLResponse).statusCode)
  }
}

/** The cookie goes to the host alone, which redirects nothing. */
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

/**
 * Gives the host the tokens of the Live Activities (#67): the one that starts them, and each activity's own, for which
 * iOS wakes the app when the host has started one. All again with every page and when the app is opened: before the
 * sign-in the host takes none, and it may not have been reached.
 */
@MainActor
final class LiveActivities {
  static let shared = LiveActivities()
  private var start: Data?
  private var followed: Set<String> = []

  func follow() {
    Task {
      for await token in Activity<ThreadAttributes>.pushToStartTokenUpdates {
        start = token
        give()
      }
    }
    for activity in Activity<ThreadAttributes>.activities { follow(activity) }
    Task { for await activity in Activity<ThreadAttributes>.activityUpdates { follow(activity) } }
  }

  func give() {
    if let start { Task { await send(start, thread: nil) } }
    for activity in Activity<ThreadAttributes>.activities {
      if let token = activity.pushToken { Task { await send(token, thread: activity.attributes.thread) } }
    }
    Task { await clear() }
  }

  /**
   * Ends the activities of threads that no longer work. The host cannot end one whose token it does not have: iOS may
   * withhold it until the user has allowed the activity, and from an app that does not run.
   */
  func clear() async {
    // Before the host is asked: one that starts meanwhile is not in its answer.
    let shown = Activity<ThreadAttributes>.activities
    guard !shown.isEmpty, let (data, status) = try? await Host.ask("GET", "api/live"), status == 200,
      let active = try? JSONDecoder().decode([String].self, from: data)
    else { return }
    for activity in shown where !active.contains(activity.attributes.thread) {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  private func follow(_ activity: Activity<ThreadAttributes>) {
    guard followed.insert(activity.id).inserted else { return }
    // One of an earlier run, whose token did not reach the host in time: the host cannot end it.
    let attributes = activity.attributes
    Task {
      for other in Activity<ThreadAttributes>.activities
      where other.attributes.thread == attributes.thread && other.attributes.began < attributes.began {
        await other.end(nil, dismissalPolicy: .immediate)
      }
    }
    Task {
      for await token in activity.pushTokenUpdates { await send(token, thread: activity.attributes.thread) }
    }
  }

  private func send(_ token: Data, thread: String?) async {
    var body: [String: Any] = [
      "token": token.map { String(format: "%02x", $0) }.joined(), "environment": Shell.apnsEnvironment,
    ]
    if let thread { body["thread"] = thread }
    // iOS wakes the app for a token for a few seconds only, unless it asks for more: 30 s at most, over `Host`'s 20.
    let time = UIApplication.shared.beginBackgroundTask()
    // One that does not arrive is given again with the next page, or when the app is opened (`give`).
    _ = try? await Host.post("api/live", body)
    UIApplication.shared.endBackgroundTask(time)
  }
}
