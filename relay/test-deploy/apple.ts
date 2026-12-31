// A server in the place of Apple, for a test deploy of the relay. A token that
// begins with "dead" is one that Apple takes no more.
export default {
  async fetch(request) {
    await request.text()
    const isDead = new URL(request.url).pathname.startsWith("/3/device/dead")
    return isDead
      ? Response.json(
          { reason: "Unregistered", timestamp: Date.now() },
          { status: 410 },
        )
      : new Response(null, { status: 200 })
  },
} satisfies ExportedHandler
