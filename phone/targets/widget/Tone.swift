import SwiftUI

/// The colors of `src/ui/tokens.ts`, each as light and dark. A unit test
/// compares the two files.
struct Tone: ShapeStyle {
  static let bg = Tone("#ffffff", "#181818")
  static let mutedFg = Tone("#5b5b5b", "#a4a4a4")
  static let fg = Tone("#0a0a0a", "#fafafa")
  static let border = Tone("#e5e5e5", "#ffffff14")
  static let live = Tone("#1762b6", "#86c3ff")
  static let attn = Tone("#8a6000", "#f3d268")
  static let brand = Tone("#667c15", "#c2de67")

  private let light: Color
  private let dark: Color

  private init(_ light: String, _ dark: String) {
    self.light = Self.color(light)
    self.dark = Self.color(dark)
  }

  func resolve(in environment: EnvironmentValues) -> Color.Resolved {
    color(environment.colorScheme).resolve(in: environment)
  }

  func color(_ scheme: ColorScheme) -> Color { scheme == .dark ? dark : light }

  /// "#rrggbb", or "#rrggbbaa".
  private static func color(_ hex: String) -> Color {
    let digits = hex.dropFirst()
    let value = UInt64(digits, radix: 16) ?? 0
    let rgba = digits.count == 8 ? value : value << 8 | 0xff
    func part(_ shift: UInt64) -> Double { Double(rgba >> shift & 0xff) / 255 }
    return Color(.sRGB, red: part(24), green: part(16), blue: part(8), opacity: part(0))
  }
}

enum Geist: String {
  case regular = "Geist-Regular"
  case medium = "Geist-Medium"
  case strong = "Geist-SemiBold"
}

extension View {
  /// It follows the text size of iOS, by the ramp of `style`.
  func geist(_ weight: Geist, _ size: CGFloat, _ style: Font.TextStyle = .footnote) -> some View {
    font(.custom(weight.rawValue, size: size, relativeTo: style).monospacedDigit())
  }
}

/// The leaf of `src/ui/leaf.tsx`.
struct Leaf: View {
  let size: CGFloat

  var body: some View {
    LeafShape().frame(width: size, height: size).accessibilityHidden(true)
  }
}

private struct LeafShape: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
    /// An arc of the picture, which goes clockwise there or not.
    func arc(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat, _ from: CGPoint, _ to: CGPoint, clockwise: Bool) {
      func angle(_ point: CGPoint) -> Angle { .radians(atan2(point.y - y, point.x - x)) }
      // The y axis of SwiftUI goes down, so its word for the way is the other one.
      path.addArc(
        center: at(x, y), radius: radius, startAngle: angle(from), endAngle: angle(to), clockwise: !clockwise)
    }
    // The outer part: "M32 224V128A96 96 0 0 1 128 32H224A116.06 116.06 0 0 1 144.08 114.56A114 114 0 0 0 62 224Z"
    path.move(to: at(32, 224))
    path.addLine(to: at(32, 128))
    arc(128, 128, 96, at(32, 128), at(128, 32), clockwise: true)
    path.addLine(to: at(224, 32))
    let top = Self.center(at(224, 32), at(144.08, 114.56), 116.063291139, clockwise: true)
    arc(top.x, top.y, 116.063291139, at(224, 32), at(144.08, 114.56), clockwise: true)
    let stem = Self.center(at(144.08, 114.56), at(62, 224), 114, clockwise: false)
    arc(stem.x, stem.y, 114, at(144.08, 114.56), at(62, 224), clockwise: false)
    path.closeSubpath()
    // The inner part: "M90 224A86 86 0 0 1 151.92 141.44A144.06 144.06 0 0 0 224 93.23V128A96 96 0 0 1 128 224Z"
    path.move(to: at(90, 224))
    let low = Self.center(at(90, 224), at(151.92, 141.44), 86, clockwise: true)
    arc(low.x, low.y, 86, at(90, 224), at(151.92, 141.44), clockwise: true)
    let edge = Self.center(at(151.92, 141.44), at(224, 93.23079251), 144.063291139, clockwise: false)
    arc(edge.x, edge.y, 144.063291139, at(151.92, 141.44), at(224, 93.23079251), clockwise: false)
    path.addLine(to: at(224, 128))
    arc(128, 128, 96, at(224, 128), at(128, 224), clockwise: true)
    path.closeSubpath()
    return path.applying(
      // The box of the picture is 256 wide, with 32 free on each side.
      CGAffineTransform(translationX: rect.minX, y: rect.minY)
        .scaledBy(x: rect.width / 256, y: rect.height / 256))
  }

  /// The center of a small arc between two points, as SVG draws it.
  private static func center(_ from: CGPoint, _ to: CGPoint, _ radius: CGFloat, clockwise: Bool) -> CGPoint {
    let half = CGPoint(x: (to.x - from.x) / 2, y: (to.y - from.y) / 2)
    let length = hypot(half.x, half.y)
    let height = (max(0, radius * radius - length * length)).squareRoot() / length * (clockwise ? 1 : -1)
    return CGPoint(x: from.x + half.x - half.y * height, y: from.y + half.y + half.x * height)
  }
}
