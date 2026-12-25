import { copyInput, portMessage, readFrame, readPortResponse, subscriptions, type RpcFrame, type RpcTransport } from '@satoriapp/rpc'
import { listen, type RpcPort } from './port.ts'

type Request = ReturnType<typeof portMessage.start>

interface PendingCall {
  receive(frame: RpcFrame): void
  fail(error: Error): void
  queued?: Request
  nextSeq: number
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export function createPortRpcClient(): RpcTransport & {
  attach(port: RpcPort): void
  close(error?: unknown): void
} & Required<Pick<RpcTransport, 'onDisconnect'>> {
  const pending = new Map<number, PendingCall>()
  const listeners = subscriptions()
  const disconnectListeners = new Set<() => void>()
  let nextId = 0
  let port: RpcPort | undefined
  let disconnected: Error | undefined
  let unlisten: (() => void) | undefined

  function failCall(call: PendingCall, error: Error) {
    try { call.fail(error) }
    catch (cause) { console.error(cause) }
  }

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
    const callbacks = [...disconnectListeners]
    disconnectListeners.clear()
    for (const call of calls) failCall(call, error)
    for (const listener of callbacks) {
      try { listener() }
      catch (cause) { console.error(cause) }
    }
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
        failCall(call, failure)
      }
    }
  }

  function receive(input: unknown) {
    const message = readPortResponse(input)
    if (!message) return disconnect(new Error('Invalid RPC port response.'))
    if (message.type === 'event') {
      try {
        listeners.emit(message.topic, message.payload)
      } finally {
        sendControl(portMessage.received)
      }
      return
    }
    const { id } = message
    const call = pending.get(id)
    if (!call) return
    if (message.type === 'failure') {
      pending.delete(id)
      failCall(call, new Error(message.error))
      return
    }
    try {
      const frame = readFrame(message.frame)
      if (frame.seq === call.nextSeq) {
        if (frame.type === 'return' || frame.type === 'error') pending.delete(id)
        else call.nextSeq++
      }
      // The core ignores repeats and rejects gaps. A repeated terminal frame
      // must not remove the call while it is still waiting for the real end.
      call.receive(frame)
    } catch (error) {
      if (pending.delete(id)) sendControl(portMessage.cancel(id))
      failCall(call, asError(error))
      return
    }
    // A call can be cancelled from its receive callback. Only acknowledge a
    // frame while that particular call is still active.
    if (pending.get(id) === call)
      sendControl(portMessage.pull(id))
  }

  return {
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
    close(error?: unknown): void {
      disconnect(error === undefined ? new Error('RPC message port closed.') : asError(error))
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
    start(route, args, receive, fail) {
      if (disconnected) {
        fail(disconnected)
        return () => {}
      }
      let input: unknown[]
      try {
        // postMessage copies immediately; a queued request must also fix its binary input.
        input = copyInput(args, !port)
      } catch (error) {
        fail(asError(error))
        return () => {}
      }
      const request = portMessage.start(nextId++, route, input)
      const call: PendingCall = { receive, fail, nextSeq: 0 }
      pending.set(request.id, call)
      if (port) sendRequest(port, request, call)
      else call.queued = request
      return () => {
        if (!pending.delete(request.id)) return
        if (!call.queued) sendControl(portMessage.cancel(request.id))
      }
    },
    subscribe(topic, listener) {
      return disconnected ? () => {} : listeners.subscribe(topic, listener)
    },
  }
}
