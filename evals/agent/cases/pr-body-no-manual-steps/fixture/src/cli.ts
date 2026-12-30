import { slugify } from "./slugify.ts"

const title = process.argv.slice(2).join(" ")
if (!title) {
  console.error("usage: bun src/cli.ts <title>")
  process.exit(1)
}
console.log(slugify(title))
