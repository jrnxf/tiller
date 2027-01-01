import ActivityKit
import SwiftUI
import WidgetKit

/// The Live Activity of one machine. The runner starts, updates and ends it.
struct MachineActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: MachineActivityAttributes.self) { context in
      LockScreen(context: context)
    } dynamicIsland: { context in
      let state = Shown(context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 8) {
            Leaf(size: 18).foregroundStyle(state.mark)
            Text(state.name).geist(.medium, 14).foregroundStyle(Tone.mutedFg).lineLimit(1)
          }
          .padding(.leading, 8)
        }
        DynamicIslandExpandedRegion(.bottom) {
          CountsLine(state: state, isWide: true).padding(.horizontal, 8)
        }
      } compactLeading: {
        Leaf(size: 19).foregroundStyle(state.mark).padding(.leading, 2)
      } compactTrailing: {
        Text("\(state.first)").geist(.strong, 16, .callout).foregroundStyle(state.tone)
          .contentTransition(.numericText(value: Double(state.first)))
          .padding(.trailing, 2)
          .accessibilityLabel(state.label)
      } minimal: {
        Leaf(size: 20).foregroundStyle(state.tone)
          .accessibilityElement().accessibilityLabel(state.label)
      }
      .widgetURL(state.link)
      // The system gives the island its dark look. Its colors follow it.
      .keylineTint(Tone.brand.color(.dark))
    }
  }
}

/// What an activity shows.
private struct Shown {
  let name: String
  let counts: Counts
  /// No push came for 15m, so nobody knows if the counts are still true.
  let isStale: Bool
  let link: URL

  init(_ context: ActivityViewContext<MachineActivityAttributes>) {
    // The push holds no name, because Apple can read it.
    name = Vault.machine(context.attributes.runner)?.name ?? "tiller"
    counts = context.state
    isStale = context.isStale
    link = threadLink(context.attributes.runner, context.state.thread)
  }

  /// The number that counts most.
  var first: Int { counts.needsYou > 0 ? counts.needsYou : counts.working }

  /// The color of the leaf: grey with old counts.
  var mark: Tone { isStale ? .mutedFg : .brand }

  var tone: Tone {
    if isStale { return .mutedFg }
    return counts.needsYou > 0 ? .attn : counts.working > 0 ? .live : .mutedFg
  }

  var since: String { "No answer since \(hour(counts.time))" }

  var label: String {
    let words = [
      counts.needsYou > 0 ? "\(counts.needsYou) \(needWords(counts.needsYou))" : nil,
      counts.working > 0 ? "\(counts.working) working" : nil,
      counts.needsYou + counts.working == 0 ? "Nothing runs" : nil,
      isStale ? since : nil,
    ]
    return ([name] + words.compactMap { $0 }).joined(separator: ". ")
  }
}

private struct LockScreen: View {
  let context: ActivityViewContext<MachineActivityAttributes>

  var body: some View {
    let state = Shown(context)
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 7) {
        Leaf(size: 16).foregroundStyle(state.mark)
        Text(state.name).geist(.medium, 13)
        Spacer(minLength: 8)
        if state.isStale { Text(state.since).geist(.regular, 13).layoutPriority(1) }
      }
      .foregroundStyle(Tone.mutedFg)
      .lineLimit(1)
      CountsLine(state: state, isWide: false)
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 14)
    // iOS cuts an activity at 160 points.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    // Not `activityBackgroundTint`: iOS keeps one color of it, and the words
    // follow the Lock Screen, so they were pale on white in light mode.
    .background(Tone.bg.opacity(0.93))
    .widgetURL(state.link)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(state.label)
  }
}

private struct CountsLine: View {
  let state: Shown
  /// The two counts are at the two ends of the line.
  let isWide: Bool

  var body: some View {
    let counts = state.counts
    HStack(alignment: .firstTextBaseline, spacing: 0) {
      if counts.needsYou > 0 {
        Count(number: counts.needsYou, word: needWords(counts.needsYou), tone: state.isStale ? .mutedFg : .attn)
      }
      if counts.needsYou > 0 && counts.working > 0 {
        if isWide { Spacer(minLength: 12) } else { Color.clear.frame(width: 28, height: 1) }
      }
      if counts.working > 0 {
        Count(number: counts.working, word: "working", tone: state.isStale ? .mutedFg : .live)
      }
      if counts.needsYou + counts.working == 0 {
        // As high as a number, so the activity keeps its height.
        Text("Nothing runs").geist(.medium, 15, .subheadline).foregroundStyle(Tone.mutedFg)
          .overlay(alignment: .leading) { Text(" ").geist(.strong, 28, .title).hidden() }
          .frame(minHeight: 32)
      }
      if !isWide || counts.needsYou == 0 || counts.working == 0 { Spacer(minLength: 0) }
    }
    .lineLimit(1)
    .minimumScaleFactor(0.7)
  }
}

private struct Count: View {
  let number: Int
  let word: String
  let tone: Tone
  @Environment(\.accessibilityReduceMotion) private var isStill

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Text("\(number)").geist(.strong, 28, .title).tracking(-0.5)
        .contentTransition(isStill ? .opacity : .numericText(value: Double(number)))
      Text(word).geist(.medium, 15, .subheadline)
    }
    .foregroundStyle(tone)
  }
}
