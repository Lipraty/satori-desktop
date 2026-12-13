import { isRpcFrame, startCall, type RpcCall, type RpcFrame, type RpcTransport } from '@satoriapp/rpc'
import { isMessage, listen, type Listener, type RpcPort } from './port.ts'

interface Request {
  type: 'start'
  id: number
  route: string
  payload: unknown
}

interface PendingCall {
  receive(frame: RpcFrame): void
  fail(error: Error): void
  queued?: Request
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export function createPortRpcClient(): RpcTransport & {
  attach(port: RpcPort): void
  close(): void
  call(route: string, payload?: unknown): RpcCall<unknown>
} & Required<Pick<RpcTransport, 'onDisconnect'>> {
  const pending = new Map<number, PendingCall>()
  const listeners = new Map<string, Set<Listener>>()
  const disconnectListeners = new Set<() => void>()
  let nextId = 0
  let port: RpcPort | undefined
  let disconnected: Error | undefined
  let unlisten: (() => void) | undefined

  function disconnect(error: Error) {
    if (disconnected) return
    disconnected = error
    unlisten?.()
    unlisten = undefined
    port?.close()
    port = undefined
    const calls = [...pending.values()]
    pending.clear()
    listeners.clear()
    const subscriptions = [...disconnectListeners]
    disconnectListeners.clear()
    for (const call of calls) call.fail(error)
    for (const listener of subscriptions) listener()
  }

  function sendControl(message: unknown) {
    if (!port) return
    try {
      port.postMessage(message)
    } catch (error) {
      disconnect(asError(error))
    }
  }

  function sendRequest(attached: RpcPort, request: Request, call: PendingCall) {
    try {
      attached.postMessage(request)
    } catch (error) {
      const failure = asError(error)
      if (failure.name !== 'DataCloneError') {
        disconnect(failure)
      } else if (pending.get(request.id) === call) {
        pending.delete(request.id)
        call.fail(failure)
      }
    }
  }

  function receive(message: unknown) {
    if (!isMessage(message)) return
    if (message.type === 'event' && typeof message.topic === 'string') {
      try {
        const subscribers = listeners.get(message.topic)
        if (subscribers) for (const listener of subscribers) {
          try { listener(message.payload) } catch { console.error('An RPC event listener failed.') }
        }
      } finally {
        sendControl({ type: 'received' })
      }
      return
    }
    if ((message.type !== 'frame' && message.type !== 'failure') || !Number.isSafeInteger(message.id)) return
    const id = message.id as number
    const call = pending.get(id)
    if (!call) return
    if (message.type === 'failure') {
      pending.delete(id)
      call.fail(new Error(typeof message.error === 'string' ? message.error : 'Invalid RPC transport failure.'))
      return
    }
    if (!isRpcFrame(message.frame)) {
      pending.delete(id)
      sendControl({ type: 'cancel', id })
      call.fail(new Error('Invalid RPC frame.'))
      return
    }
    const frame = message.frame
    const terminal = frame.type === 'return' || frame.type === 'error'
    if (terminal) pending.delete(id)
    try {
      call.receive(frame)
    } catch (error) {
      if (!terminal) {
        pending.delete(id)
        sendControl({ type: 'cancel', id })
      }
      call.fail(asError(error))
      return
    }
    // A call can be cancelled from its receive callback. Only acknowledge a
    // frame while that particular call is still active.
    if (!terminal && pending.get(id) === call)
      sendControl({ type: 'pull', id })
  }

  const transport = {
    attach(attached: RpcPort): void {
      if (port || disconnected) {
        attached.close()
        return
      }
      port = attached
      unlisten = listen(attached, receive, disconnect)
      try {
        attached.start()
      } catch (error) {
        disconnect(asError(error))
        return
      }
      for (const call of pending.values()) {
        if (!port) break
        if (call.queued) {
          const request = call.queued
          delete call.queued
          sendRequest(attached, request, call)
        }
      }
    },
    close(): void {
      disconnect(new Error('RPC message port closed.'))
    },
    onDisconnect(listener: () => void): () => void {
      if (disconnected) {
        listener()
        return () => {}
      }
      const subscription = () => listener()
      disconnectListeners.add(subscription)
      return () => { disconnectListeners.delete(subscription) }
    },
    start(route: string, payload: unknown, receive: (frame: RpcFrame) => void, fail: (error: Error) => void): () => void {
      if (disconnected) {
        fail(disconnected)
        return () => {}
      }
      const request: Request = { type: 'start', id: nextId++, route, payload }
      const call: PendingCall = { receive, fail }
      pending.set(request.id, call)
      if (port) {
        sendRequest(port, request, call)
      } else {
        try {
          request.payload = structuredClone(payload)
          call.queued = request
        } catch (error) {
          pending.delete(request.id)
          call.fail(asError(error))
        }
      }
      return () => {
        if (!pending.delete(request.id)) return
        if (!call.queued) sendControl({ type: 'cancel', id: request.id })
      }
    },
    call(route: string, payload?: unknown): RpcCall<unknown> {
      return startCall(transport, route, payload)
    },
    subscribe(topic: string, listener: Listener): () => void {
      if (disconnected) return () => {}
      let topicListeners = listeners.get(topic)
      if (!topicListeners) listeners.set(topic, topicListeners = new Set())
      const subscription = (payload: unknown) => listener(payload)
      topicListeners.add(subscription)
      return () => {
        const subscribers = listeners.get(topic)
        if (subscribers?.delete(subscription) && !subscribers.size) listeners.delete(topic)
      }
    },
  }
  return transport
}
