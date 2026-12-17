// The Duo drill of #25 and #58 in the simulator, against the shell: unfold, turn upright and back, bring the keyboard
// up and down, and tap. It prints where the window, the page and its controls are (`SLK <name> <frame>`) and saves a
// screenshot of each state to SLK_SHOTS. Only testKeyboard sends something; the rest opens `…` and focuses the composer.
// `TEST_RUNNER_SLK_LINK=<sign-in link> TEST_RUNNER_SLK_SHOTS=<folder> xcodebuild test …`
import XCTest

@MainActor
final class DuoDrill: XCTestCase {
  let app = XCUIApplication()
  let shots = ProcessInfo.processInfo.environment["SLK_SHOTS"]

  /** A part of the page or of the app's rail by its accessible name, whatever its role. */
  func named(_ label: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
  }

  /** The app's own rail: native buttons in the status column. */
  func rail(_ label: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }

  /** The Duo's rail (Apple Duo HIG): top navigation circle + vertical action capsule, overflow menu, Changes, Settings + Back. */
  func railWorks() {
    for label in ["Threads", "Review changes", "New thread", "Actions"] {
      XCTAssertTrue(rail(label).waitForExistence(timeout: 5), label)
    }
    rail("Actions").tap()
    XCTAssertTrue(named("Rename thread").waitForExistence(timeout: 3), "… overflow from the rail")
    record("r1-rail-menu")
    // The menu's, which is after the gear of the threads' pane.
    app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Settings'")).allElementsBoundByIndex.last?.tap()
    XCTAssertTrue(app.webViews.firstMatch.staticTexts["Providers"].waitForExistence(timeout: 5), "Settings")
    XCTAssertTrue(rail("Back").waitForExistence(timeout: 3), "Back in rail on Settings")
    record("r2-settings")
    rail("Back").tap()
    sleep(1)
    XCTAssertFalse(app.webViews.firstMatch.staticTexts["Providers"].exists, "Back left Settings")
    record("r3-back")
    rail("Review changes").tap()
    record("r4-changes")
    rail("Threads").tap()
    record("r5-threads")
  }

  func record(_ name: String) {
    sleep(2)
    let window = app.windows.firstMatch.frame
    let page = app.webViews.firstMatch.frame
    let more = named("Actions")
    print("SLK \(name) window \(window) page \(page) actions \(more.exists ? "\(more.frame)" : "-")")
    if let shots {
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(shots)/\(name).png"))
    }
  }

  /** Whether a real tap on `…` opens its sheet, and closes it again. */
  func tapsLand(_ name: String) -> Bool {
    let more = named("Actions")
    guard more.waitForExistence(timeout: 5) else { return false }
    more.tap()
    let opened = named("Rename thread").waitForExistence(timeout: 3)
    print("SLK \(name) taps \(opened ? "land" : "MISS")")
    record("\(name)-sheet")
    // Closed by a tap outside it, on the scrim.
    if opened { app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.97)).tap() }
    sleep(1)
    return opened
  }

  /** Launches the app at `link`, and accepts iOS's question about notifications, which it asks once. */
  func launch(_ link: String) {
    app.launchArguments = ["-SLKLink", link]
    app.launch()
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
    if allow.waitForExistence(timeout: 3) { allow.tap() }
  }

  /** Where nothing answers, the app says so and offers Retry, in place of a blank page (#63). */
  func testUnreachable() throws {
    launch("https://127.0.0.1:1/")
    XCTAssertTrue(app.staticTexts["Can't reach slk"].waitForExistence(timeout: 15))
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'does not answer'")).firstMatch.exists)
    XCTAssertTrue(app.buttons["Retry"].exists)
    record("u1-unreachable")
    app.buttons["Retry"].tap()
    XCTAssertTrue(app.staticTexts["Can't reach slk"].waitForExistence(timeout: 15), "still unreachable after Retry")
  }

  /**
   * The app's own parts take the appearance chosen in the page, also at the next launch, and give it back to iOS. A
   * simulator that was just made or erased ignores a change of its appearance until it is restarted.
   */
  func testAppearance() throws {
    let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SLK_LINK"], "TEST_RUNNER_SLK_LINK")
    XCUIDevice.shared.appearance = .light
    XCUIDevice.shared.hinge?.angle = 180
    XCUIDevice.shared.orientation = .portrait
    /** Launches the app and chooses a theme in Settings, whatever an earlier run left there. */
    func choose(_ theme: String) {
      launch(link)
      XCTAssertTrue(named("Actions").waitForExistence(timeout: 20))
      named("Actions").tap()
      let menu = NSPredicate(format: "label IN {'Light appearance', 'Dark appearance'}")
      XCTAssertTrue(app.descendants(matching: .any).matching(menu).firstMatch.waitForExistence(timeout: 5), "`…`")
      // The menu's, which is after the gear of the threads' pane.
      app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Settings'")).allElementsBoundByIndex.last?.tap()
      let select = app.webViews.firstMatch.descendants(matching: .any)
        .matching(NSPredicate(format: "label BEGINSWITH 'Theme' AND value != ''")).firstMatch
      XCTAssertTrue(select.waitForExistence(timeout: 5), "Theme")
      select.tap()
      XCTAssertTrue(app.buttons[theme].waitForExistence(timeout: 5), theme)
      app.buttons[theme].tap()
    }
    choose("Dark")
    record("a1-dark")
    app.terminate()
    launch("https://127.0.0.1:1/")
    XCTAssertTrue(app.staticTexts["Can't reach slk"].waitForExistence(timeout: 15))
    record("a2-dark-unreachable")
    app.terminate()
    choose("System")
    record("a3-system-light")
    named("Back").tap()
    XCUIDevice.shared.appearance = .dark
    record("a4-system-dark")
    // The page has heard of it: it offers the other one.
    named("Actions").tap()
    XCTAssertTrue(named("Light appearance").waitForExistence(timeout: 5), "the page follows iOS again")
    XCUIDevice.shared.appearance = .light
    XCTAssertTrue(named("Dark appearance").waitForExistence(timeout: 5), "and back")
  }

  /** An iPhone without a hinge: upright, turned and back, the keyboard both ways, and taps after each. */
  func testPhone() throws {
    if XCUIDevice.shared.hinge != nil { throw XCTSkip("the Duo has its own drill") }
    let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SLK_LINK"], "TEST_RUNNER_SLK_LINK")
    XCUIDevice.shared.orientation = .portrait
    launch(link)
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20))
    sleep(4)
    record("p1-upright")
    let upright = tapsLand("p1")
    XCUIDevice.shared.orientation = .landscapeLeft
    record("p2-turned")
    let turned = tapsLand("p2")
    XCUIDevice.shared.orientation = .portrait
    record("p3-upright-again")
    let message = app.webViews.firstMatch.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Message' OR placeholderValue BEGINSWITH 'Ask'")).firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 5))
    message.tap()
    record("p4-keyboard-up")
    app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
    record("p5-keyboard-down")
    let afterKeyboard = tapsLand("p5")
    XCTAssertTrue(upright, "taps upright")
    XCTAssertTrue(turned, "taps turned")
    XCTAssertTrue(afterKeyboard, "taps after the keyboard")
  }

  /** Sending keeps the keyboard up for the next prompt, and WebKit's form bar (↑ ↓ ✓) is not over it (#86). Sends a prompt. */
  func testKeyboard() throws {
    let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SLK_LINK"], "TEST_RUNNER_SLK_LINK")
    XCUIDevice.shared.hinge?.angle = 180
    XCUIDevice.shared.orientation = .portrait
    launch(link)
    let message = app.webViews.firstMatch.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Message' OR placeholderValue BEGINSWITH 'Ask'")).firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 20))
    sleep(2)
    message.tap()
    let keyboard = app.keyboards.firstMatch
    XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "the on-screen keyboard")
    app.typeText("Once more")
    record("k1-typed")
    XCTAssertFalse(app.toolbars.buttons["Done"].exists || app.buttons["Next"].exists, "WebKit's form bar")
    named("Send").tap()
    record("k2-sent")
    XCTAssertTrue(keyboard.exists, "the keyboard after sending")
    app.typeText("/")
    let choice = app.webViews.firstMatch.descendants(matching: .any)
      .matching(NSPredicate(format: "label MATCHES '/[a-z].*'")).firstMatch
    XCTAssertTrue(choice.waitForExistence(timeout: 5), "the commands")
    record("k3-commands")
    let command = String(choice.label.prefix { $0 != " " })
    choice.tap()
    record("k4-chosen")
    XCTAssertTrue(keyboard.exists, "the keyboard after choosing a command")
    let written = message.value as? String ?? ""
    XCTAssertTrue(written.contains(command), "the chosen \(command) is in the field, which has \(written)")
  }

  /**
   * A link to the web opens over the thread, and closing it leaves the reader's place and the draft as they were; what
   * is no web address is the system's (#82). Wants a thread with links "the map" (https) and "the hut" (mailto).
   */
  func testLinks() throws {
    let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SLK_LINK"], "TEST_RUNNER_SLK_LINK")
    XCUIDevice.shared.hinge?.angle = 180
    XCUIDevice.shared.orientation = .portrait
    launch(link)
    let page = app.webViews.firstMatch
    let message = page.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Message' OR placeholderValue BEGINSWITH 'Ask'")).firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 20))
    sleep(2)
    message.tap()
    app.typeText("A draft")
    page.swipeDown()
    page.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.2)).tap()
    sleep(2)
    let draft = message.value as? String
    let map = try XCTUnwrap(page.links.matching(identifier: "the map").allElementsBoundByIndex.first { $0.isHittable })
    let at = map.frame
    record("l1-thread")
    map.tap()
    let close = app.buttons.matching(NSPredicate(format: "label IN {'Done', 'Close'}")).firstMatch
    XCTAssertTrue(close.waitForExistence(timeout: 10), "the page over the thread")
    XCTAssertEqual(app.state, .runningForeground)
    record("l2-page")
    // By its place: a tap on the element itself does not reach Safari's process on every iPhone.
    close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    sleep(2)
    record("l3-back")
    XCTAssertFalse(close.exists, "the page is closed")
    XCTAssertEqual(map.frame, at, "what was read stays in place")
    XCTAssertEqual(message.value as? String, draft, "the draft")
    let hut = try XCTUnwrap(page.links.matching(identifier: "the hut").allElementsBoundByIndex.first { $0.isHittable })
    hut.tap()
    XCTAssertFalse(close.waitForExistence(timeout: 3), "an email address is not a page")
  }

  func testDrill() throws {
    if XCUIDevice.shared.hinge == nil { throw XCTSkip("no hinge: not a Duo") }
    let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SLK_LINK"], "TEST_RUNNER_SLK_LINK")
    XCUIDevice.shared.orientation = .portrait
    XCUIDevice.shared.hinge?.angle = 0
    launch(link)
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20))
    sleep(4)
    record("1-closed")

    // The open Duo's screen is wide by nature: `.portrait` holds it wide, `.landscapeLeft` upright.
    XCUIDevice.shared.hinge?.angle = 180
    XCUIDevice.shared.orientation = .portrait
    record("2-open-wide")
    railWorks()
    XCUIDevice.shared.orientation = .landscapeLeft
    record("3-open-upright")
    let uprightRail = ["Threads", "Review changes", "New thread", "Actions"].map(rail)
    XCTAssertTrue(uprightRail.allSatisfy(\.exists), "the rail in the clock's band")
    XCTAssertTrue(uprightRail.allSatisfy { $0.frame.maxY < 82 && $0.frame.maxX < 300 }, "the rail left of the clock")
    let beforeTurn = tapsLand("3")
    rail("Threads").tap()
    record("3-threads")
    rail("Back").tap()
    sleep(1)
    XCUIDevice.shared.orientation = .portrait
    record("4-open-wide-again")
    let afterTurn = tapsLand("4")

    // The keyboard: focus the composer, type, then tap away from it so it goes down.
    let message = app.webViews.firstMatch.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Message' OR placeholderValue BEGINSWITH 'Ask'")).firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 5))
    message.tap()
    record("5-keyboard-up")
    app.typeText("x")
    app.typeText(XCUIKeyboardKey.delete.rawValue)
    app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
    record("6-keyboard-down")
    let afterKeyboard = tapsLand("6")

    XCUIDevice.shared.orientation = .landscapeLeft
    message.tap()
    record("7-upright-keyboard-up")
    app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
    record("8-upright-keyboard-down")
    let afterUpright = tapsLand("8")

    XCTAssertTrue(beforeTurn, "taps upright")
    XCTAssertTrue(afterTurn, "taps after turning")
    XCTAssertTrue(afterKeyboard, "taps after the keyboard")
    XCTAssertTrue(afterUpright, "taps after the keyboard upright")
  }
}
