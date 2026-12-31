// A thread whose agent shows images with `chat.show` (spec of the images in
// replies, 4.2): one, three, ten, a tiny icon, a tall page, a chart with no
// background, one whose file is gone, and one of an older runner. The bytes
// are SVG drawings here. A real runner refuses an SVG and keeps a PNG.
import {
  ago,
  block,
  call,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

export const SHOWN_IMAGES_ID = "2f6b8d14-5a7c-4e39-9b02-d1c4e7a80f56"

type Image = {
  name: string
  width: number
  height: number
  caption?: string
  /** The drawing, or null for a file that is gone. */
  draw: string | null
  /** The entry has no size, as of an older runner. */
  old?: boolean
}

const BARS = [320, 210, 260, 150, 290, 180]

/** The page of an app, with a chart of bars. */
function page(width: number, height: number, hue: number): string {
  const unit = width / 20
  const bars = BARS.map((tall, index) => {
    const h = (tall / 400) * unit * 6
    return `<rect x="${unit * (2 + index * 2.8)}" y="${unit * 10 - h}" width="${unit * 1.8}" height="${h}" rx="${unit / 8}" fill="hsl(${hue} 45% 55%)"/>`
  }).join("")
  const rows = Array.from(
    { length: Math.max(0, Math.floor(height / unit - 12)) },
    (_, index) =>
      `<rect x="${unit}" y="${unit * (11.5 + index)}" width="${unit * (10 + ((index * 5) % 8))}" height="${unit / 3}" rx="${unit / 6}" fill="#d9d9d9"/>`,
  ).join("")
  return `<rect width="${width}" height="${height}" fill="#fafafa"/><rect width="${width}" height="${unit * 1.5}" fill="hsl(${hue} 25% 25%)"/><text x="${unit}" y="${unit * 3}" font-family="sans-serif" font-size="${unit * 0.9}" fill="#222">Split times</text>${bars}${rows}`
}

const shot = (n: number): Image => ({
  name: `splits-${n}.png`,
  width: 1440,
  height: 900,
  draw: page(1440, 900, n * 36),
})

const ICON: Image = {
  name: "favicon.png",
  width: 16,
  height: 16,
  draw: '<circle cx="8" cy="8" r="7" fill="#c2410c"/>',
}

const TURNS: { ask: string; before: string; after: string; images: Image[] }[] =
  [
    {
      ask: "Show me the new split list.",
      before: "The split list has its own chart now.",
      after: "Each bar is one lap. The list under it keeps the order.",
      images: [{ ...shot(1), caption: "The split list with its chart" }],
    },
    {
      ask: "Compare the three themes.",
      before: "These are the three themes.",
      after: "I pick the second one: its bars have the most contrast.",
      images: [
        { ...shot(2), caption: "Moss" },
        { ...shot(5), caption: "Sea, with the bars of the last race" },
        { ...shot(8), caption: "Plum" },
      ],
    },
    {
      ask: "Show each lap.",
      before: "Ten laps, in order.",
      after: "Lap 7 is the slowest.",
      images: Array.from({ length: 10 }, (_, n) => ({
        ...shot(n),
        name: `lap-${n + 1}.png`,
      })),
    },
    {
      ask: "Show the icon, the whole page, the phone and the chart.",
      before: "The icon is 16 pixels wide, and the page is long.",
      after: "The chart has no background.",
      images: [
        ICON,
        {
          name: "whole-page.png",
          width: 1440,
          height: 16_000,
          caption: "The whole results page, from the top to the foot",
          draw: page(1440, 16_000, 200),
        },
        {
          name: "phone.png",
          width: 780,
          height: 1688,
          caption:
            "The list on a phone, with the name of each runner, the time of each lap and the gap to the lap before it. The slowest lap has a mark, and the row of the leader stays at the top when the list scrolls.",
          draw: page(780, 1688, 20),
        },
        {
          name: "chart.png",
          width: 800,
          height: 500,
          caption: "A chart with no background",
          draw: '<path d="M60 20V440H780" fill="none" stroke="#111" stroke-width="4"/><path d="M60 400L200 300L340 340L480 180L620 220L770 60" fill="none" stroke="#1d4ed8" stroke-width="6"/><text x="70" y="480" font-family="sans-serif" font-size="28" fill="#111">Lap</text>',
        },
        {
          name: "logo.png",
          width: 640,
          height: 320,
          caption: "The logo for a dark page, with white lines",
          draw: '<circle cx="160" cy="160" r="90" fill="none" stroke="#fff" stroke-width="16"/><path d="M160 105V160L200 185" fill="none" stroke="#fff" stroke-width="14"/><text x="290" y="185" font-family="sans-serif" font-size="72" fill="#fff">Splits</text>',
        },
        {
          name: "banner.png",
          width: 3000,
          height: 120,
          draw: '<rect width="3000" height="120" fill="#365314"/>',
        },
      ],
    },
    {
      ask: "Show the old ones again.",
      before: "The first file is gone, and the second has no size.",
      after: "Both are from an older run.",
      images: [
        { ...shot(3), name: "gone.png", draw: null },
        { ...shot(4), name: "older.png", old: true },
      ],
    },
  ]

const files: NonNullable<FakeFixture["files"]> = []

function show(turn: string, step: number, image: Image, at: number): Line[] {
  const { name, width, height, caption, draw, old } = image
  const id = `shown-${turn}-${step}`
  if (draw !== null) {
    files.push({
      id,
      name,
      type: "image/svg+xml",
      text: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${draw}</svg>`,
    })
  }
  const input = {
    path: `shots/${name}`,
    ...(caption === undefined ? {} : { caption }),
  }
  const [start, asked, ...end] = call(
    turn,
    step,
    "mcp__chat__show",
    input,
    at,
    at - 400,
    `Shown to the owner: ${name}`,
  )
  const shown: Line = {
    turn,
    ago: at - 300,
    event: {
      type: "chat.show",
      toolUseId: `toolu_${turn}_${step}`,
      file: {
        id,
        name,
        kind: "image",
        bytes: 48_213,
        ...(old === true ? {} : { width, height }),
      },
      caption: caption ?? null,
    },
  }
  return [start, asked, shown, ...end].filter((line) => line !== undefined)
}

const lines = TURNS.flatMap(({ ask, before, after, images }, index) => {
  const turn = `i${index + 1}`
  const start = ago(60 - index * 10)
  const last = images.length + 2
  return [
    message(turn, start, ask),
    runStart(turn, start),
    ...block(turn, 1, "text", before, start - 2000, start - 3000),
    ...images.flatMap((image, n) =>
      show(turn, n + 2, image, start - 4000 - n * 1000),
    ),
    ...block(turn, last, "text", after, start - 20_000, start - 21_000),
    result(turn, start - 21_000),
  ]
})

export const shownImages: FakeFixture = {
  id: SHOWN_IMAGES_ID,
  start: {
    title: "Show the split list in pictures",
    place: { repository: "example/race-timer", branch: "feat/split-chart" },
    provider: "claude",
    model: MODEL,
    permissionMode: "acceptEdits",
  },
  state: "idle",
  lines,
  files,
}
