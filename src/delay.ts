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

/** The moments when a lost connection is worth another try at once: the network returns, or the viewer does. */
export const onReturn = (run: () => void, signal: AbortSignal) => {
  window.addEventListener('online', run, { signal })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run() }, { signal })
}
