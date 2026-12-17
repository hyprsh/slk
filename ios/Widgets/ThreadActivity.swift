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
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 6)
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
