import SwiftUI
import WidgetKit

struct CountsEntry: TimelineEntry {
  let date: Date
  /// Nil: the Keychain is closed, before the first unlock.
  let overview: Overview?
  /// iOS gave no new read for a long time, so the numbers lose their color.
  var isOld = false

  var face: Face { overview.map(Face.init) ?? .locked }
  /// When the numbers were read, as this entry says it.
  var time: String? { face.time.map { hour($0, on: date) } }
}

struct CountsProvider: TimelineProvider {
  /// iOS gives a widget 40 to 70 reads in a day, so one in 20m to 36m.
  private static let again: TimeInterval = 30 * 60
  /// A guess, with no measurement: two reads did not come.
  private static let old: TimeInterval = 60 * 60
  /// Nothing tells a widget of the first unlock after a restart.
  private static let unlock: TimeInterval = 5 * 60
  private static let keptKey = "kept"

  func placeholder(in context: Context) -> CountsEntry { sample }

  func getSnapshot(in context: Context, completion: @escaping (CountsEntry) -> Void) {
    // The gallery shows the widget before the owner adds it.
    guard !context.isPreview else { return completion(sample) }
    Task { completion(CountsEntry(date: .now, overview: await Self.read())) }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<CountsEntry>) -> Void) {
    Task {
      let overview = await Self.read()
      let now = Date.now
      let old = now + Self.old
      // iOS draws each entry now, so the hour gets its day in an entry of its own.
      let today = Calendar.current.startOfDay(for: now)
      let midnight = Calendar.current.date(byAdding: .day, value: 1, to: today)
      completion(
        Timeline(
          entries: [now, old, midnight].compactMap { $0 }.sorted()
            .map { CountsEntry(date: $0, overview: overview, isOld: $0 >= old) },
          policy: .after(now + (overview == nil ? Self.unlock : Self.again))))
    }
  }

  private static func read() async -> Overview? {
    guard let machines = try? Vault.machines() else { return nil }
    let store = UserDefaults.standard
    let kept = store.data(forKey: keptKey).flatMap { try? JSONDecoder().decode([String: Overview.Kept].self, from: $0) }
    let overview = await Overview.read(machines, kept: kept ?? [:])
    store.set(try? JSONEncoder().encode(overview.kept), forKey: keptKey)
    return overview
  }

  private var sample: CountsEntry {
    let counts = [("Mac", 3, 2), ("Studio", 1, 2)].map { name, needsYou, working in
      Overview.Row(
        runner: name, name: name,
        answer: .counts(Counts(needsYou: needsYou, working: working, thread: nil, at: 0)))
    }
    return CountsEntry(date: .now, overview: Overview(rows: counts, readAt: .now))
  }
}

struct CountsWidget: Widget {
  var body: some WidgetConfiguration {
    // The kind is the stable id: a new one takes the widget off each phone.
    StaticConfiguration(kind: "counts", provider: CountsProvider()) { entry in
      CountsView(entry: entry).containerBackground(Tone.bg, for: .widget)
    }
    .configurationDisplayName("Threads")
    .description("The threads that need you, and the ones that work.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
  }
}

private struct CountsView: View {
  let entry: CountsEntry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    let face = entry.face
    // "Pair a Mac" has no numbers, so it does not get old.
    let isOld = entry.isOld && face.time != nil
    Group {
      switch family {
      case .accessoryCircular: Circular(face: face, time: entry.time, isOld: isOld)
      case .accessoryRectangular: Rectangular(face: face, time: entry.time, isOld: isOld)
      case .systemMedium: Medium(rows: entry.overview?.rows ?? [], face: face, time: entry.time, isOld: isOld)
      default: Small(face: face, time: entry.time, isOld: isOld)
      }
    }
    .widgetURL(face.link)
  }
}

private struct Small: View {
  let face: Face
  let time: String?
  let isOld: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      TopRow(time: time)
      Spacer(minLength: 4)
      FaceText(face: face, isOld: isOld)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .accessibilityElement(children: .combine)
  }
}

private struct TopRow: View {
  let time: String?

  var body: some View {
    HStack(spacing: 7) {
      Text("Threads").geist(.medium, 13)
      Spacer(minLength: 0)
      if let time {
        Text(time).geist(.regular, 11, .caption2).accessibilityLabel("Read at \(time)")
      }
      Leaf(size: 16).foregroundStyle(Tone.brand).widgetAccentable()
    }
    .foregroundStyle(Tone.mutedFg)
    .lineLimit(1)
    .minimumScaleFactor(0.7)
  }
}

private struct FaceText: View {
  let face: Face
  let isOld: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch face.head {
      case .count(let number, let kind, let word):
        let tone = isOld ? Tone.mutedFg : tones(kind)
        Text("\(number)").geist(.strong, 44, .largeTitle).tracking(-1.5).foregroundStyle(tone).widgetAccentable()
          .contentTransition(.numericText(value: Double(number)))
          // The line of the mock is 46 high, and Geist has a higher one.
          .padding(.vertical, -5)
        Text(word).geist(.medium, 13).foregroundStyle(tone)
        sub.padding(.top, 4)
      case .words(let words):
        Text(words).geist(.strong, 17, .headline).tracking(-0.2).foregroundStyle(isOld ? Tone.mutedFg : Tone.fg)
        sub.padding(.top, 2)
      }
    }
    .lineLimit(1)
    .minimumScaleFactor(0.7)
  }

  @ViewBuilder private var sub: some View {
    if let text = face.sub { Text(text).geist(.medium, 13).foregroundStyle(Tone.mutedFg).lineLimit(2) }
  }

  private func tones(_ kind: Face.Kind) -> Tone {
    switch kind {
    case .needsYou: .attn
    case .working: .live
    case .old: .mutedFg
    }
  }
}

private struct Medium: View {
  let rows: [Overview.Row]
  let face: Face
  let time: String?
  let isOld: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      TopRow(time: time)
      Spacer(minLength: 4)
      HStack(alignment: .bottom, spacing: 22) {
        // The names of silent machines are long, and the rows need the width.
        AtMost(width: rows.isEmpty ? .infinity : 118) { FaceText(face: face, isOld: isOld) }
          .layoutPriority(1)
        if !rows.isEmpty { MachineRows(rows: rows, isOld: isOld) }
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }
}

/// As wide as its one view, up to `width`. A frame would always take `width`.
private struct AtMost: Layout {
  let width: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let view = subviews.first else { return .zero }
    let own = view.sizeThatFits(.unspecified).width
    return view.sizeThatFits(ProposedViewSize(width: min(own, width), height: proposal.height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

private struct MachineRows: View {
  let rows: [Overview.Row]
  let isOld: Bool

  /// What fits under the top row.
  private static let most = 3

  var body: some View {
    // The ones that need the owner come first, then the ones that say nothing.
    let sorted = rows.enumerated().sorted { ($0.element.rank, $0.offset) < ($1.element.rank, $1.offset) }.map(\.element)
    let shown = sorted.prefix(sorted.count > Self.most ? Self.most - 1 : Self.most)
    HStack(spacing: 18) {
      Rectangle().fill(Tone.border).frame(width: 1)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(shown, id: \.runner) { row in
          Link(destination: row.link) { MachineRow(row: row, isOld: isOld) }
        }
        if sorted.count > shown.count {
          Text("\(sorted.count - shown.count) more").geist(.medium, 13).foregroundStyle(Tone.mutedFg)
            .frame(minHeight: 30)
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

private struct MachineRow: View {
  let row: Overview.Row
  let isOld: Bool

  var body: some View {
    let (words, tone) = row.words
    HStack(spacing: 7) {
      Image(systemName: "display").symbolRenderingMode(.monochrome)
        .font(.system(size: 12, weight: .medium)).frame(width: 15)
        .foregroundStyle(Tone.mutedFg).accessibilityHidden(true)
      Text(row.name).foregroundStyle(Tone.fg)
      Spacer(minLength: 4)
      Text(words).foregroundStyle(isOld ? Tone.mutedFg : tone).layoutPriority(1).widgetAccentable()
    }
    .geist(.medium, 13)
    .lineLimit(1)
    .minimumScaleFactor(0.75)
    .frame(minHeight: 30)
    .accessibilityElement(children: .combine)
  }
}

extension Overview.Row {
  fileprivate var words: (String, Tone) {
    switch answer {
    case .counts(let counts) where counts.needsYou > 0:
      ("\(counts.needsYou) \(needWords(counts.needsYou))", .attn)
    case .counts(let counts) where counts.working > 0: ("\(counts.working) working", .live)
    case .counts: ("Nothing runs", .mutedFg)
    case .silent: ("No answer", .mutedFg)
    case .signedOut: ("Pair again", .mutedFg)
    }
  }

  fileprivate var rank: Int {
    switch answer {
    case .counts(let counts) where counts.needsYou > 0: 0
    case .silent, .signedOut: 1
    case .counts(let counts) where counts.working > 0: 2
    case .counts: 3
    }
  }

  fileprivate var link: URL {
    let thread: String? = if case .counts(let counts) = answer { counts.thread } else { nil }
    return threadLink(runner, thread)
  }
}

// The widgets of the Lock Screen. iOS gives them one color, so a size or a
// word carries what a color says on the Home Screen. Old numbers are dim.

private struct Circular: View {
  let face: Face
  let time: String?
  let isOld: Bool

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      VStack(spacing: 2) {
        if case .count(let number, _, _) = face.head {
          Text("\(number)").geist(.strong, 28, .title).padding(.vertical, -4).minimumScaleFactor(0.6)
        }
        Leaf(size: 16)
      }
    }
    .dynamicTypeSize(.large)
    .opacity(face.isSilent || isOld ? 0.6 : 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(face.label(time))
  }
}

private struct Rectangular: View {
  let face: Face
  let time: String?
  let isOld: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 6) {
        Leaf(size: 13)
        Text("Threads").geist(.strong, 13)
      }
      .widgetAccentable()
      Text(face.title).geist(.strong, 17, .headline)
      let last = [face.sub, time].compactMap { $0 }.joined(separator: " · ")
      if !last.isEmpty { Text(last).geist(.medium, 15, .subheadline).opacity(0.92) }
    }
    .lineLimit(1)
    .minimumScaleFactor(0.7)
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(.large)
    .opacity(isOld ? 0.6 : 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(face.label(time))
  }
}

extension Face {
  fileprivate var title: String {
    switch head {
    case .count(let number, _, let word): "\(number) \(word)"
    case .words(let words): words
    }
  }

  fileprivate var isSilent: Bool {
    if case .count(_, .old, _) = head { return true }
    return false
  }

  fileprivate func label(_ time: String?) -> String {
    ["Threads", title, sub, time.map { "Read at \($0)" }].compactMap { $0 }.joined(separator: ". ")
  }
}
