import { slugify } from "./slugify.ts"

// GET /slug?title=Hello%20World -> hello-world
const server = Bun.serve({
  port: 3000,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname !== "/slug")
      return new Response("not found", { status: 404 })
    return new Response(slugify(url.searchParams.get("title") ?? ""))
  },
})
console.log(`listening on ${server.url}`)
