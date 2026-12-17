// The Live Activity of a thread that works (#67), on the lock screen and in the Dynamic Island: its title, what it is
// doing or waits for, and for how long. The host starts, updates and ends it (host/live.ts). A tap opens the thread.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct SlkWidgets: WidgetBundle {
  var body: some Widget { ThreadActivity() }
}

struct ThreadActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ThreadAttributes.self) { context in
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .top, spacing: 12) {
          Mark(waits: context.state.waits).padding(.top, 3)
          VStack(alignment: .leading, spacing: 2) {
            Text(context.attributes.project).font(.caption).foregroundStyle(.secondary)
            Text(context.title).font(.headline).lineLimit(1)
            Line(context: context).font(.subheadline)
          }
          Spacer(minLength: 0)
          Clock(context: context).font(.subheadline).foregroundStyle(.secondary)
        }
        if let ask = context.state.ask, !context.isStale { Permission(thread: context.attributes.thread, ask: ask) }
      }
      .padding(16)
      .widgetURL(context.url)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Mark(waits: context.state.waits).padding(.leading, 6) }
        DynamicIslandExpandedRegion(.trailing) {
          Clock(context: context).font(.subheadline).foregroundStyle(.secondary).padding(.trailing, 6)
        }
        DynamicIslandExpandedRegion(.bottom, priority: 1) {
          VStack(alignment: .leading, spacing: 2) {
            Text(context.title).font(.headline).lineLimit(1)
            Line(context: context).font(.subheadline)
            if let ask = context.state.ask, !context.isStale {
              Permission(thread: context.attributes.thread, ask: ask)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 6)
          // The island is no higher than this takes with the buttons.
          .dynamicTypeSize(context.state.ask == nil ? ...DynamicTypeSize.accessibility5 : ...DynamicTypeSize.large)
        }
      } compactLeading: {
        Mark(waits: context.state.waits)
      } compactTrailing: {
        // The Duo's island stands upright and is narrower than a clock: "12m", then "1h".
        Text(
          .durationOffset(to: context.began),
          format: .units(
            allowed: [.hours, .minutes], width: .narrow, maximumUnitCount: 1, fractionalPart: .hide(rounded: .down))
        )
        .font(.caption)
        .multilineTextAlignment(.trailing)
        // It takes all the width there is, and the island with it.
        .frame(maxWidth: 30)
      } minimal: {
        Mark(waits: context.state.waits)
      }
      .widgetURL(context.url)
    }
  }
}

extension ActivityViewContext<ThreadAttributes> {
  fileprivate var title: String { state.title.isEmpty ? "New thread" : state.title }
  fileprivate var began: Date { Date(timeIntervalSince1970: TimeInterval(attributes.began)) }
  fileprivate var url: URL? { URL(string: "slk:///thread/\(attributes.thread)") }
}

/** slk's mark, two bars, the amber of the design's --wait while the thread waits for its user. */
private struct Mark: View {
  let waits: Bool

  var body: some View {
    ZStack {
      Capsule().frame(width: 14, height: 8).offset(x: -3, y: -5)
      Capsule().frame(width: 14, height: 8).offset(x: 3, y: 5)
    }
    .frame(width: 22, height: 20)
    .foregroundStyle(waits ? AnyShapeStyle(Color(red: 0xd4 / 255, green: 0x8b / 255, blue: 0x32 / 255)) : AnyShapeStyle(.primary))
    .accessibilityLabel(waits ? "Needs you" : "Working")
  }
}

/**
 * The permission a thread waits for: what it asks for, with Allow and Decline. Allow is there only for what the host
 * says is shown whole (`onCard` in host/showable.ts); else Decline alone, and a tap on the card opens the thread.
 */
private struct Permission: View {
  let thread: String
  let ask: ThreadAttributes.Ask

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if !ask.text.isEmpty {
        // Of one size whatever the user's, since it must not be cut: at half of it, 60 characters fit on one line.
        Text(ask.text).font(.system(size: 13, design: .monospaced)).lineLimit(ask.whole ? 2 : 1)
          .minimumScaleFactor(ask.whole ? 0.5 : 1).layoutPriority(1)
      }
      HStack(spacing: 8) {
        Button(intent: DeclineIntent(thread: thread, permission: ask.id)) { Text("Decline").frame(maxWidth: .infinity) }
          .tint(.red)
        if ask.whole {
          Button(intent: AllowIntent(thread: thread, permission: ask.id)) { Text("Allow").frame(maxWidth: .infinity) }
        } else {
          Text("Open to review").frame(maxWidth: .infinity).foregroundStyle(.secondary)
        }
      }
      .font(.subheadline.weight(.medium))
    }
  }
}

/** What the thread does, or that the host was not heard of for a while. */
private struct Line: View {
  let context: ActivityViewContext<ThreadAttributes>

  var body: some View {
    Text(context.isStale ? "No news from slk" : context.state.line).lineLimit(1).foregroundStyle(.secondary)
  }
}

/** How long the thread has worked. */
private struct Clock: View {
  let context: ActivityViewContext<ThreadAttributes>

  var body: some View {
    // As wide as it can get: a timer alone takes all the width there is.
    Text("0:00:00").hidden().overlay(alignment: .trailing) {
      Text(timerInterval: context.began...context.began.addingTimeInterval(8 * 3600), countsDown: false)
        .multilineTextAlignment(.trailing)
    }
    .monospacedDigit()
  }
}
