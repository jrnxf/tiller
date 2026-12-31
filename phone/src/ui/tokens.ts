// The design tokens of the phone app. The colors are the ones of
// web/src/index.css (light, and dark with the Charcoal surfaces) in sRGB. This
// file imports nothing, so a test and a script can read it too.

/** Each color as [light, dark]. */
export const colors = {
  /** Behind a list of cards. */
  page: ["#f7f7f7", "#171717"],
  /** The screen. */
  bg: ["#ffffff", "#181818"],
  /** A card and the composer. */
  card: ["#ffffff", "#1c1c1c"],
  /** The bubble of the owner, inline code, the quiet button. */
  fill: ["#f3f3f3", "#262626"],
  /** The code block. */
  subtle: ["#fafafa", "#171717"],
  fg: ["#0a0a0a", "#fafafa"],
  /** The title of a snoozed or settled row. */
  softFg: ["#333333", "#d1d1d1"],
  /** Meta text and steps. */
  mutedFg: ["#5b5b5b", "#a4a4a4"],
  /** The main button, compose, send. */
  primary: ["#171717", "#e5e5e5"],
  onPrimary: ["#fafafa", "#171717"],
  /** The line of a card and between rows. */
  border: ["#e5e5e5", "#ffffff14"],
  /** The edge of an outline button and of a field. */
  borderStrong: ["#d1d1d1", "#ffffff29"],
  /** Working. */
  live: ["#1762b6", "#86c3ff"],
  liveDot: ["#2a80e2", "#52a9fe"],
  liveSoft: ["#2a80e21c", "#52a9fe24"],
  /** Needs you. */
  attn: ["#8a6000", "#f3d268"],
  attnDot: ["#e2b000", "#f3c935"],
  attnSoft: ["#f1ca4738", "#f3c93524"],
  /** Ready, connected. */
  pass: ["#0b7643", "#66c189"],
  passSoft: ["#0b76431f", "#66c1891f"],
  /** Failed, Remove, an error. */
  fail: ["#b70012", "#fd7273"],
  failSoft: ["#b700121a", "#fd72731f"],
  /** A merged pull request. */
  merged: ["#6f51bb", "#a68bfb"],
  /** A bar of a skeleton. */
  bone: ["#ededed", "#272727"],
  /** The leaf. */
  brand: ["#667c15", "#c2de67"],
} as const satisfies Record<string, readonly [light: string, dark: string]>

export type ColorName = keyof typeof colors

export const space = {
  screen: 16,
  /** The sides of a screen that is one column of text. */
  column: 24,
  cardX: 14,
  cardY: 12,
  cardGap: 8,
  buttonGap: 8,
  metaGap: 6,
  composerX: 10,
} as const

export const radius = {
  mark: 4,
  inlineCode: 5,
  chip: 6,
  button: 10,
  code: 10,
  field: 12,
  card: 14,
  bubble: 14,
  composer: 18,
} as const

/** Each one is a least height: larger text makes the part higher. */
export const height = {
  row: 64,
  settingRow: 48,
  buttonOnHome: 36,
  buttonInThread: 44,
  primaryButton: 50,
  field: 50,
} as const

/** The bar of a screen and the space under it. */
export const BAR = 53

/** The smallest side of a part that takes a touch. */
export const TOUCH = 44

export const motion = {
  easeOut: [0.23, 1, 0.32, 1],
  easeInOut: [0.77, 0, 0.175, 1],
  press: { scale: 0.97, inMs: 100, outMs: 160 },
  rowPress: { inMs: 0, outMs: 200 },
  /** A card goes away together with `listMove` of the rows below it. */
  cardLeave: { scale: 0.98, ms: 150 },
  listMove: { spring: { duration: 300, dampingRatio: 1 }, stillMs: 150 },
  send: { spring: { duration: 350, dampingRatio: 1 }, fromY: 16 },
  leafPulse: { from: 0.45, to: 1, ms: 1600 },
  /** The ring of a thread that works. */
  workRingTurnMs: 4000,
  /** A ring that waits on a tap. */
  waitRingTurnMs: 800,
  /** A button shows its ring after this time, so a fast answer shows none. */
  waitRingAfterMs: 400,
} as const
