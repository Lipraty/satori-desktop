interface Port {
  close(): void
  postMessage(message: unknown): void
  start(): void
}

interface EmitterPort extends Port {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  off(event: 'message', listener: (event: { data: unknown }) => void): void
  on(event: 'close', listener: () => void): void
  off(event: 'close', listener: () => void): void
}

export type RpcPort = (Port & Pick<EventTarget, 'addEventListener' | 'removeEventListener'>) | EmitterPort
export type Listener = (payload: unknown) => void

export function listen(port: RpcPort, receive: Listener, disconnect: (error: Error) => void): () => void {
  const onClose = () => disconnect(new Error('RPC message port closed.'))
  if ('addEventListener' in port) {
    const onMessage = (event: Event) => receive((event as MessageEvent<unknown>).data)
    const onError = () => disconnect(new Error('RPC message port could not deserialize a message.'))
    port.addEventListener('message', onMessage)
    port.addEventListener('messageerror', onError)
    port.addEventListener('close', onClose)
    return () => {
      port.removeEventListener('message', onMessage)
      port.removeEventListener('messageerror', onError)
      port.removeEventListener('close', onClose)
    }
  }

  // Electron's MessagePortMain emits MessageEvent objects through EventEmitter.
  const onMessage = (event: { data: unknown }) => receive(event.data)
  port.on('message', onMessage)
  port.on('close', onClose)
  return () => {
    port.off('message', onMessage)
    port.off('close', onClose)
  }
}

export function isMessage(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}
