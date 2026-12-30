/**
 * The channels whose message has not come yet. A channel that nothing holds
 * can be collected with its message, and the message never comes.
 */
const waiting = new Set<MessageChannel>()

/**
 * Runs `run` in a task of its own, after the tasks that wait now, such as
 * the frames of a stream that a busy page has not read yet. A message on a
 * `MessageChannel` is not held back in a hidden page, as a timer is (the
 * scheduler of React uses one too): the closed window of the Mac app still
 * shows its alerts and its Dock badge.
 */
export function nextTask(run: () => void): void {
  if (typeof MessageChannel === "undefined") {
    setTimeout(run, 0)
    return
  }
  const channel = new MessageChannel()
  waiting.add(channel)
  channel.port1.addEventListener("message", () => {
    waiting.delete(channel)
    // An open port keeps a Bun or Node process alive.
    channel.port1.close()
    run()
  })
  channel.port1.start()
  channel.port2.postMessage(null)
}
