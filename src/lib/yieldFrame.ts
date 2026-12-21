/**
 * Yield control back to the browser event loop so rendering and user
 * interactions can proceed between heavy computation steps.
 *
 * Uses MessageChannel instead of setTimeout(fn, 0) because browsers clamp
 * setTimeout to a minimum of ~4ms after nesting. MessageChannel posts a
 * macrotask with no artificial delay — the same approach React's own
 * scheduler uses internally.
 */
export const yieldFrame = (() => {
  const channel = new MessageChannel()
  const callbacks: Array<() => void> = []
  channel.port1.onmessage = () => callbacks.shift()?.()
  return () => new Promise<void>(resolve => {
    callbacks.push(resolve)
    channel.port2.postMessage(null)
  })
})()
