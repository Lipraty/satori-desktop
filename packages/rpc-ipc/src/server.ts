import { copyOutput, evaluate, type RpcFrame, type RpcInvoker, type RpcPeer } from '@satoriapp/rpc'
import { Service, type Context } from 'cordis'
import { isMessage, listen, type RpcPort } from './port.ts'

interface Call {
  controller: AbortController
  frames: AsyncGenerator<RpcFrame>
  pulling: boolean
  waiting: boolean
}

const maxPendingEvents = 256

interface Peer {
  unlisten: () => void
  calls: Map<number, Call>
  pendingEvents: number
}

function createPortRpcServer(router: RpcInvoker) {
  const ports = new Map<RpcPort, Peer>()

  function cancel(peer: Peer, id: number) {
    const call = peer.calls.get(id)
    if (!call) return
    peer.calls.delete(id)
    call.controller.abort()
    // return() can wait for an in-flight next(); abort first so an
    // abort-aware handler can release that wait and run its finally block.
    void call.frames.return(undefined).catch(() => {})
  }

  function detach(port: RpcPort) {
    const peer = ports.get(port)
    if (!peer) return
    ports.delete(port)
    peer.unlisten()
    for (const id of peer.calls.keys()) cancel(peer, id)
    port.close()
  }

  function send(port: RpcPort, message: unknown) {
    try {
      port.postMessage(message)
    } catch {
      detach(port)
    }
  }

  async function advance(port: RpcPort, peer: Peer, id: number, call: Call) {
    if (call.pulling) return
    call.pulling = true
    try {
      const result = await call.frames.next()
      if (peer.calls.get(id) !== call) return
      if (result.done) {
        cancel(peer, id)
        send(port, { type: 'failure', id, error: 'RPC evaluation ended without a terminal frame.' })
        return
      }
      const frame = result.value
      const terminal = frame.type === 'return' || frame.type === 'error'
      if (terminal) peer.calls.delete(id)
      else call.waiting = true
      try {
        // postMessage clones before the generator can advance again.
        port.postMessage({ type: 'frame', id, frame })
      } catch (error) {
        if (!terminal) peer.calls.delete(id)
        call.controller.abort()
        void call.frames.return(undefined).catch(() => {})
        send(port, { type: 'failure', id, error: error instanceof Error ? error.message : String(error) })
        return
      }
      if (terminal) void call.frames.return(undefined).catch(() => {})
    } catch (error) {
      if (peer.calls.get(id) !== call) return
      cancel(peer, id)
      send(port, { type: 'failure', id, error: error instanceof Error ? error.message : String(error) })
    } finally {
      call.pulling = false
    }
  }

  return {
    attach(port: RpcPort, identity?: RpcPeer): () => void {
      if (ports.has(port)) return () => {}
      const invoker: RpcInvoker = identity ? {
        invoke: (route, payload, controller) => router.invoke(route, payload, controller, identity),
      } : router
      const peer: Peer = { unlisten: () => {}, calls: new Map(), pendingEvents: 0 }
      peer.unlisten = listen(port, message => {
        if (!isMessage(message)) return
        if (message.type === 'received') {
          if (peer.pendingEvents) peer.pendingEvents--
          return
        }
        if (!Number.isSafeInteger(message.id) || (message.id as number) < 0) return
        const id = message.id as number
        if (message.type === 'start' && typeof message.route === 'string') {
          if (peer.calls.has(id)) {
            cancel(peer, id)
            send(port, { type: 'failure', id, error: 'Duplicate RPC call id.' })
            return
          }
          const controller = new AbortController()
          const call: Call = { controller, frames: evaluate(invoker, message.route, message.payload, controller), pulling: false, waiting: false }
          peer.calls.set(id, call)
          void advance(port, peer, id, call)
        } else if (message.type === 'cancel') {
          cancel(peer, id)
        } else if (message.type === 'pull') {
          const call = peer.calls.get(id)
          if (call?.waiting) {
            call.waiting = false
            void advance(port, peer, id, call)
          }
        }
      }, () => detach(port))
      ports.set(port, peer)
      try {
        port.start()
      } catch {
        detach(port)
      }
      return () => detach(port)
    },
    emit(topic: string, payload: unknown): void {
      if (!ports.size) return
      const event = { type: 'event', topic, payload: copyOutput(payload) }
      for (const [port, peer] of ports) {
        if (peer.pendingEvents >= maxPendingEvents) {
          detach(port)
          continue
        }
        peer.pendingEvents++
        send(port, event)
      }
    },
    close(): void {
      for (const port of ports.keys()) detach(port)
    },
  }
}

declare module 'cordis' {
  interface Context {
    rpcIpc: RpcIpc
  }
}

export default class RpcIpc extends Service {
  static inject = ['rpc']
  private attachPort!: (port: RpcPort, peer?: RpcPeer) => () => void

  constructor(ctx: Context) {
    super(ctx, 'rpcIpc')
  }

  *[Service.init]() {
    const server = createPortRpcServer(this.ctx.rpc)
    yield server.close
    this.attachPort = server.attach
    yield this.ctx.rpc.transport(server.emit)
  }

  attach(port: RpcPort, peer?: RpcPeer) {
    return this.ctx.effect(() => this.attachPort(port, peer))
  }
}
