import { Service, type Context } from 'cordis'
import { utilityProcess, type ForkOptions, type WebFrameMain } from 'electron'

declare module 'cordis' {
  interface Context {
    'electron:process': ElectronProcess
  }
}

export interface ElectronForkOptions extends ForkOptions {
  entry: string
  args?: string[]
  readyTimeoutMs?: number
  shutdownTimeoutMs?: number
  onUnexpectedExit?: (code: number) => void
}

export interface ElectronChild {
  readonly exited: Promise<number>
  connectPort(targetFrame: WebFrameMain, channel: string): void
}

export class ElectronProcess extends Service {
  static inject = ['electron:ipc']

  constructor(ctx: Context) {
    super(ctx, 'electron:process')
  }

  async fork({ entry, args, readyTimeoutMs = 30_000, shutdownTimeoutMs = 5_000, onUnexpectedExit, ...options }: ElectronForkOptions): Promise<ElectronChild> {
    const ready = Promise.withResolvers<void>()
    const exited = Promise.withResolvers<number>()
    let connectPort!: ElectronChild['connectPort']
    const dispose = this.ctx.effect(() => {
      const child = utilityProcess.fork(entry, args, options)
      let state: 'starting' | 'running' | 'stopping' | 'exited' = 'starting'
      const startupTimeout = setTimeout(() => {
        ready.reject(new Error(`Electron utility process did not become ready: ${entry}`))
      }, readyTimeoutMs)
      const onMessage = (message: unknown) => {
        if (message && typeof message === 'object' && 'type' in message && message.type === 'ready') {
          clearTimeout(startupTimeout)
          child.off('message', onMessage)
          state = 'running'
          ready.resolve()
        }
      }
      const onError = (type: 'FatalError', location: string) => {
        this.ctx.logger.error('Electron utility process %s at %s: %s', type, location, entry)
      }
      child.on('message', onMessage)
      child.on('error', onError)
      child.once('exit', (code) => {
        clearTimeout(startupTimeout)
        child.off('message', onMessage)
        child.off('error', onError)
        const previous = state
        state = 'exited'
        exited.resolve(code)
        if (previous === 'starting') {
          ready.reject(new Error(`Electron utility process exited before it was ready (code ${code}): ${entry}`))
        } else if (previous === 'running') {
          this.ctx.logger.error('Electron utility process exited unexpectedly (code %d): %s', code, entry)
          onUnexpectedExit?.(code)
        }
      })

      connectPort = (targetFrame, channel) => {
        if (state !== 'running')
          throw new Error('Electron utility process is not running.')
        const port = this.ctx.electron.ipc.connectPort(targetFrame, channel)
        try {
          child.postMessage({ type: 'connect' }, [port])
        } catch (error) {
          port.close()
          throw error
        }
      }

      return async () => {
        if (state === 'exited')
          return
        clearTimeout(startupTimeout)
        child.off('message', onMessage)
        if (state === 'starting')
          ready.reject(new Error(`Electron utility process stopped before it was ready: ${entry}`))
        state = 'stopping'
        const killTimeout = setTimeout(() => child.kill(), shutdownTimeoutMs)
        try {
          try {
            child.postMessage({ type: 'shutdown' })
          } catch {
            child.kill()
          }
          await exited.promise
        } finally {
          clearTimeout(killTimeout)
        }
      }
    })
    try {
      await ready.promise
    } catch (error) {
      await dispose()
      throw error
    }
    return { connectPort, exited: exited.promise }
  }
}
