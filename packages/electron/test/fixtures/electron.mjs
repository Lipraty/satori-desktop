import { EventEmitter } from 'node:events'
export const net = { fetch }
export { MessageChannel as MessageChannelMain } from 'node:worker_threads'

export const app = Object.assign(new EventEmitter(), { whenReady: async () => {} })
export const openedUrls = []
export const shell = {
  async openExternal(url) { openedUrls.push(url) },
}

class TestIpcMain extends EventEmitter {
  #handlers = new Map()

  handle(channel, handler) {
    if (this.#handlers.has(channel))
      throw new Error('Handler already registered')
    this.#handlers.set(channel, handler)
  }

  removeHandler(channel) {
    this.#handlers.delete(channel)
  }

  async invoke(channel, event, ...args) {
    const handler = this.#handlers.get(channel)
    if (!handler)
      throw new Error('No handler registered')
    return handler(event, ...args)
  }
}

export const ipcMain = new TestIpcMain()
