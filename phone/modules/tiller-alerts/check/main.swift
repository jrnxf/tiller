// Opens the alert that the runner sealed, with the code of the extension
// (phone/README.md says how to run it). It needs a Mac, and no simulator.
import Foundation
import UserNotifications

func check(_ isTrue: Bool, _ what: String) {
  guard !isTrue else { return print("ok    \(what)") }
  print("FAIL  \(what)")
  exit(1)
}

struct Fixture: Decodable { let key, id, box, text: String }

let file = URL(fileURLWithPath: CommandLine.arguments[1])
let sealed = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
let words = try JSONSerialization.jsonObject(with: Data(sealed.text.utf8)) as? [String: Any] ?? [:]

let push = UNMutableNotificationContent()
push.title = "tiller"
push.body = "A thread needs you"
push.userInfo = ["runner": "runner-1", "id": sealed.id, "box": sealed.box]

let alert = AlertBox(of: push.userInfo, key: sealed.key)?.content(from: push, previews: .always)
check(alert?.title == words["title"] as? String, "the title is the thread")
check(alert?.subtitle == words["subtitle"] as? String, "the subtitle is the kind and the place")
check(alert?.body == words["body"] as? String, "the body is the whole command")
check(alert?.categoryIdentifier == AlertCategory.approval, "it has Approve and Deny")
check(alert?.userInfo["thread"] as? String == words["thread"] as? String, "a tap knows the thread")

let hidden = AlertBox(of: push.userInfo, key: sealed.key)?.content(from: push, previews: .never)
check(hidden?.categoryIdentifier == AlertCategory.thread, "a phone that hides each text has no button")

let otherKey = String(sealed.key.reversed())
check(AlertBox(of: push.userInfo, key: otherKey) == nil, "another key opens nothing")
check(AlertBox(of: push.userInfo, key: nil) == nil, "a machine with no key opens nothing")
push.userInfo["id"] = "1b0f4f6e-3d0c-4d0a-9a53-3f0b8a1c2d4e"
check(AlertBox(of: push.userInfo, key: sealed.key) == nil, "a box of another alert opens nothing")
