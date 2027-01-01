// Proves where an address of a web page goes (phone/README.md says how to run
// it). It needs a Mac, and no simulator.
import Foundation

func check(_ isTrue: Bool, _ what: String) {
  guard !isTrue else { return print("ok    \(what)") }
  print("FAIL  \(what)")
  exit(1)
}

let rule = PageRule(origin: URL(string: "https://studio.example.com:8443")!)!
func way(_ url: String, _ place: PageRule.Place = .page, tap: Bool = true) -> PageRule.Way {
  rule.way(to: URL(string: url)!, in: place, isTap: tap)
}

check(way("https://studio.example.com:8443/board", tap: false) == .stay, "a page of the machine stays")
check(way("https://STUDIO.example.com:8443/board") == .stay, "the case of the host does not count")
check(way("https://studio.example.com:8443/board", .window) == .stay, "a new window of the machine stays")
for other in [
  "https://example.com/", "https://studio.example.com/", "http://studio.example.com:8443/",
  "https://studio.example.com.evil.example:8443/", "https://studio.example.com:8443@evil.example/",
  "https://user@studio.example.com:8443/", "mailto:a@example.com", "tel:1", "javascript:alert(1)",
  "file:///etc/hosts", "blob:https://studio.example.com:8443/1", "data:text/html,a", "about:blank",
] {
  check(way(other) == .browser, "a tap leaves the view: \(other)")
  check(way(other, tap: false) == .refuse, "a script opens nothing: \(other)")
}
check(way("about:srcdoc", .frame, tap: false) == .stay, "a frame with content of the page stays")
check(way("https://example.com/", .frame) == .refuse, "a frame of another origin does not load")
check(PageRule(origin: URL(string: "http://studio.example.com")!) == nil, "a machine with no https has no page")
