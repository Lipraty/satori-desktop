import type { RpcCall, RpcTransport } from '@satoriapp/rpc'
import { defineComponent, type Component, type Fiber } from 'cordis'
import { parseUiPluginSnapshot, type UiPluginEntry, type UiPluginSnapshot } from '../../shared/protocol.ts'

interface UiPluginModule { default: Component }

interface UiPluginLoaderConfig {
  onReady?: () => void
  onError?: (error: unknown) => void
  onDisconnect?: RpcTransport['onDisconnect']
  onReconnect?: RpcTransport['onReconnect']
}

interface Stylesheet {
  count: number
  loaded: Promise<void>
  remove(): void
}

function acquireStylesheet(stylesheets: Map<string, Stylesheet>, src: string) {
  let stylesheet = stylesheets.get(src)
  if (!stylesheet) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = src
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    link.onload = () => resolve()
    link.onerror = () => reject(new Error(`Failed to load UI stylesheet: ${src}`))
    stylesheet = {
      count: 0,
      loaded: promise,
      remove() {
        link.remove()
        reject(new DOMException('UI stylesheet released', 'AbortError'))
      },
    }
    stylesheets.set(src, stylesheet)
    document.head.append(link)
  }
  stylesheet.count++
  const acquired = stylesheet
  return {
    loaded: acquired.loaded,
    release() {
      if (--acquired.count) return
      stylesheets.delete(src)
      acquired.remove()
    },
  }
}

interface EntryJob {
  src: string
  stopped: boolean
  fiber?: Fiber
  releaseStyles?: () => void
}

export default defineComponent({
  name: 'sad:ui-plugin-loader',
  inject: ['rpc'],
  *apply(ctx, {
    onReady, onError, onDisconnect, onReconnect,
  }: UiPluginLoaderConfig) {
    const stylesheets = new Map<string, Stylesheet>()
    const jobs = new Map<string, EntryJob>()
    const retiring = new Map<string, Promise<void>>()
    let initial = true
    let connected = true
    let watching: RpcCall<UiPluginSnapshot> | undefined

    function fail(error: unknown) {
      ctx.logger.error('Failed to update frontend plugins: %o', error)
      onError?.(error)
    }

    function stop(id: string, job: EntryJob) {
      if (job.stopped) return
      job.stopped = true
      const { fiber, releaseStyles } = job
      job.fiber = undefined
      job.releaseStyles = undefined
      if (!fiber) {
        releaseStyles?.()
        return
      }
      const cleanup = fiber.dispose().catch(error => ctx.logger.error(error)).finally(() => {
        releaseStyles?.()
        if (retiring.get(id) === cleanup) retiring.delete(id)
      })
      retiring.set(id, cleanup)
    }

    async function mount(entry: UiPluginEntry, job: EntryJob, after?: Promise<void>) {
      const { id, name, css } = entry
      const { src } = job
      try {
        if (after) await after
        if (job.stopped || !ctx.fiber.isRunning) return
        const module = import(/* @vite-ignore */ src) as Promise<UiPluginModule>
        const styles = css?.map(src => acquireStylesheet(stylesheets, src))
        if (styles?.length) job.releaseStyles = () => {
          for (const style of styles) style.release()
        }
        const [loaded] = await Promise.all([module, ...(styles?.map(style => style.loaded) ?? [])])
        if (job.stopped || !ctx.fiber.isRunning) return
        job.fiber = ctx.use(loaded.default)
        await job.fiber
      } catch (error) {
        if (job.stopped || !ctx.fiber.isRunning) return
        // Keep a failed declaration until the host replaces or removes it.
        stop(id, job)
        ctx.logger.error('Failed to mount UI entry %s (%s): %o', name, id, error)
      }
    }

    function receive(payload: UiPluginSnapshot) {
      if (!ctx.fiber.isRunning) return
      try {
        const snapshot = parseUiPluginSnapshot(payload)
        const desired = new Map(snapshot.entries.map(entry => [entry.id, entry.src]))
        for (const [id, job] of jobs) {
          if (desired.get(id) === job.src) continue
          jobs.delete(id)
          stop(id, job)
        }
        for (const entry of snapshot.entries) {
          if (!entry.src || jobs.has(entry.id)) continue
          const job = { src: entry.src, stopped: false }
          jobs.set(entry.id, job)
          void mount(entry, job, retiring.get(entry.id))
        }
        if (initial) {
          initial = false
          onReady?.()
        }
      } catch (error) {
        fail(error)
      }
    }

    function stopWatching() {
      const call = watching
      watching = undefined
      call?.cancel()
    }

    function refresh() {
      stopWatching()
      initial = true
      const call = ctx.rpc.call('ui.entry.list', { watch: true })
      watching = call
      call.observe(payload => {
        if (watching === call) receive(payload)
      }, error => {
        if (watching === call && ctx.fiber.isRunning) fail(error)
      })
    }

    yield async () => {
      stopWatching()
      for (const [id, job] of jobs) stop(id, job)
      jobs.clear()
      await Promise.all(retiring.values())
    }
    if (onDisconnect) yield onDisconnect(() => {
      connected = false
      stopWatching()
    })
    if (onReconnect) yield onReconnect(() => {
      connected = true
      refresh()
    })
    if (connected) refresh()
  },
})
