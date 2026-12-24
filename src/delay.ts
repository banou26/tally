/** Wait without leaving timers behind when a viewer navigates, cancels or disconnects. */
export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const stop = () => {
    clearTimeout(timer)
    reject(signal.reason)
  }
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', stop)
    resolve()
  }, ms)
  signal.addEventListener('abort', stop, { once: true })
})

/** How long to wait before the next try: longer each time, up to eight seconds, or a minute in a tab that nobody looks at. */
export const nextTry = (tries: number) => Math.min(document.hidden ? 60_000 : 8_000, 1000 * 2 ** tries)

/** The moments when a lost connection is worth another try at once: the network returns, or the viewer does. */
export const onReturn = (run: () => void, signal: AbortSignal) => {
  window.addEventListener('online', run, { signal })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run() }, { signal })
}
