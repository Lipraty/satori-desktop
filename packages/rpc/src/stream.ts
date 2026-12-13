const empty = Symbol('no pending value')

/** Subscribe and synchronously publish the current state. Only the latest pending value is kept. */
export async function* stream<T>(signal: AbortSignal, subscribe: (publish: (value: T) => void) => () => void): AsyncGenerator<T, void> {
  if (signal.aborted) return
  let active = true
  let latest: T | typeof empty = empty
  let wake: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  let failure: { error: unknown } | undefined

  function resume() {
    wake?.()
    wake = undefined
  }

  function stop() {
    if (!active) return
    active = false
    latest = empty
    resume()
    // Report cleanup failures through the generator, not the abort event.
    try { unsubscribe?.() } catch (error) { failure = { error } }
    unsubscribe = undefined
  }

  try {
    unsubscribe = subscribe(value => {
      if (!active) return
      latest = value
      resume()
    })
    if (signal.aborted) return
    signal.addEventListener('abort', stop, { once: true })
    while (active) {
      if (latest === empty) {
        const pending = Promise.withResolvers<void>()
        wake = pending.resolve
        await pending.promise
        continue
      }
      const value = latest
      latest = empty
      yield value
    }
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    if (failure) throw failure.error
  }
}
