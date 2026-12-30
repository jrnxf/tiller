// Tiny web app. Reads its port from PORT, default 3000.
const port = Number(process.env.PORT ?? 3000)

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch: () =>
    new Response(
      "<!doctype html><title>Hello</title><h1>Hello from the dev server</h1>",
      {
        headers: { "content-type": "text/html" },
      },
    ),
})

console.log(`listening on ${port}`)
