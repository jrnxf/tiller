import Foundation

/// "needs you" for one thread, else "need you".
func needWords(_ count: Int) -> String { count == 1 ? "needs you" : "need you" }

/// The hour of a read, with no "AM": a widget is too small for it. The day
/// comes with a time that is not of `day`, the day that shows it.
func hour(_ time: Date, on day: Date = .now) -> String {
  let plain = Date.FormatStyle.dateTime.hour(.defaultDigits(amPM: .omitted)).minute()
  return time.formatted(Calendar.current.isDate(time, inSameDayAs: day) ? plain : plain.weekday(.abbreviated))
}

let home = URL(string: "tiller:///")!

/// Where a tap goes: the thread that needs the owner, else Home.
func threadLink(_ runner: String, _ thread: String?) -> URL {
  // An id keeps its place in the path: no slash and no dot.
  let kept = CharacterSet.alphanumerics.union(["-", "_"])
  guard let runner = runner.addingPercentEncoding(withAllowedCharacters: kept),
    let thread = thread?.addingPercentEncoding(withAllowedCharacters: kept)
  else { return home }
  return URL(string: "tiller://thread/\(runner)/\(thread)") ?? home
}
