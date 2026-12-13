import type { RpcCall, RpcTransport } from '@satoriapp/rpc'
import { defineComponent, type Component, type Fiber } from 'cordis'
import { parseUiPluginSnapshot, type UiPluginEntry, type UiPluginSnapshot } from '../../shared/protocol.ts'

interface UiPluginModule { default: Component }

interface UiPluginLoaderConfig {
  load?: (src: string) => Promise<UiPluginModule>
  onReady?: () => void
  onEntryError?: (entry: UiPluginEntry, error: unknown) => void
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
  apply(ctx, {
    load = src => import(/* @vite-ignore */ src) as Promise<UiPluginModule>,
    onReady, onError, onEntryError, onDisconnect, onReconnect,
  }: UiPluginLoaderConfig) {
    const stylesheets = new Map<string, Stylesheet>()
    const active = new Map<string, EntryJob>()
    const retiring = new Map<string, Promise<void>>()
    const importing = new Map<string, Promise<UiPluginModule>>()
    let revision = -1
    let disposed = false
    let connected = true
    let epoch = 0
    let refreshing: RpcCall<UiPluginSnapshot> | undefined

    function fail(error: unknown) {
      ctx.logger.error('Failed to update frontend plugins: %o', error)
      onError?.(error)
    }

    function stop(id: string, job: EntryJob) {
      if (job.stopped) return
      job.stopped = true
      if (!job.fiber) {
        job.releaseStyles?.()
        return
      }
      const cleanup = job.fiber.dispose().catch(error => ctx.logger.error(error)).finally(() => {
        job.releaseStyles?.()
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
        let module = importing.get(src)
        if (!module) {
          // Share in-flight loads; the browser's ESM cache owns settled modules.
          module = load(src).finally(() => importing.delete(src))
          importing.set(src, module)
        }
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
        stop(id, job)
        ctx.logger.error('Failed to mount UI entry %s (%s): %o', name, id, error)
        onEntryError?.(entry, error)
      }
    }

    function receive(payload: UiPluginSnapshot) {
      if (disposed || !connected || !ctx.fiber.isRunning) return
      try {
        const snapshot = parseUiPluginSnapshot(payload)
        if (snapshot.revision <= revision) return
        const initial = revision === -1
        revision = snapshot.revision
        const desired = new Map(snapshot.entries.map(entry => [entry.id, entry.src]))
        for (const [id, job] of active) {
          if (desired.get(id) === job.src) continue
          active.delete(id)
          stop(id, job)
        }
        for (const entry of snapshot.entries) {
          if (!entry.src || active.has(entry.id)) continue
          const job = { src: entry.src, stopped: false }
          active.set(entry.id, job)
          void mount(entry, job, retiring.get(entry.id))
        }
        if (initial) onReady?.()
      } catch (error) {
        fail(error)
      }
    }

    function resetSnapshot() {
      epoch++
      refreshing?.cancel()
      refreshing = undefined
      revision = -1
    }

    const rpc = ctx.rpc
    async function refresh() {
      const current = epoch
      const call = rpc.call('ui.entry.list')
      refreshing = call
      try {
        const payload = await call
        if (epoch === current) receive(payload)
      } catch (error) {
        // An event can supply a newer snapshot while the request is still pending.
        if (epoch === current && revision === -1) fail(error)
      } finally {
        if (refreshing === call) refreshing = undefined
      }
    }

    // Subscribe before taking the snapshot so a racing announcement cannot be missed.
    rpc.on('ui-entries-updated', receive)
    ctx.effect(() => {
      const disconnect = onDisconnect?.(() => {
        connected = false
        resetSnapshot()
      })
      const reconnect = onReconnect?.(() => {
        connected = true
        resetSnapshot()
        void refresh()
      })
      return async () => {
        disposed = true
        disconnect?.()
        reconnect?.()
        resetSnapshot()
        for (const [id, job] of active) stop(id, job)
        active.clear()
        await Promise.all(retiring.values())
      }
    })
    void refresh()
  },
})
