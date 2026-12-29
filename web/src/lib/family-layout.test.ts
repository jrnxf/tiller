import { expect, test } from "bun:test"

import { familyLayout, type Box } from "./family-layout"

const apart = (a: Box, b: Box) =>
  a.left + a.width <= b.left + 0.01 ||
  b.left + b.width <= a.left + 0.01 ||
  a.top + a.height <= b.top + 0.01 ||
  b.top + b.height <= a.top + 0.01

test("no part of the tree covers another part or leaves the view", () => {
  const bad: string[] = []
  for (let width = 320; width <= 1600; width += 20) {
    for (let count = 1; count <= 20; count += 1) {
      const layout = familyLayout({
        width,
        parentLines: (count * 3) % 31,
        childLines: Array.from({ length: count }, (_, index) => index % 4),
      })
      const boxes = [
        layout.parent,
        ...(layout.parentLines ?? []),
        ...layout.children.flatMap(({ card, lines }) => [card, ...lines]),
      ]
      const fits = boxes.every(
        (box, index) =>
          box.left >= -0.01 &&
          box.top >= 0 &&
          box.width > 0 &&
          box.left + box.width <= width + 0.01 &&
          box.top + box.height <= layout.height &&
          boxes.slice(index + 1).every((other) => apart(box, other)),
      )
      if (!fits) bad.push(`${count} children in ${width}px`)
    }
  }

  expect(bad).toEqual([])
})
