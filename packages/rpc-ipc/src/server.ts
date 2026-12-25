import { copyInput, evaluate, portMessage, readPortRequest, type RpcFrame, type RpcInvoker, type RpcPeer } from '@satoriapp/rpc'
import { Service, type Context } from 'cordis'
import { listen, type RpcPort } from './port.ts'

interface Call {
  controller: AbortController
  frames: AsyncGenerator<RpcFrame>
  waitingForPull: boolean
}

const maxPendingEvents = 256

interface Peer {
  dispose: () => void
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
    ports.get(port)?.dispose()
  }

  function send(port: RpcPort, message: unknown) {
    try {
      port.postMessage(message)
    } catch {
      detach(port)
    }
  }

  async function advance(port: RpcPort, peer: Peer, id: number, call: Call) {
    try {
      const result = await call.frames.next()
      if (peer.calls.get(id) !== call) return
      if (result.done) throw new Error('RPC evaluation ended without a terminal frame.')
      const frame = result.value
      // postMessage clones before the generator can advance again.
      port.postMessage(portMessage.frame(id, frame))
      if (frame.type === 'return' || frame.type === 'error') {
        peer.calls.delete(id)
        void call.frames.return(undefined).catch(() => {})
      } else {
        call.waitingForPull = true
      }
    } catch (error) {
      if (peer.calls.get(id) !== call) return
      cancel(peer, id)
      send(port, portMessage.failure(id, error))
    }
  }

  return {
    attach(ctx: Context, port: RpcPort, identity?: RpcPeer): () => void {
      if (ports.has(port)) return () => {}
      const invoker: RpcInvoker = identity ? {
        invoke: (route, args, controller) => router.invoke(route, args, controller, identity),
      } : router
      let unlisten: (() => void) | undefined
      // Remote disconnect and caller disposal end the same scoped effect.
      const peer: Peer = {
        calls: new Map(),
        pendingEvents: 0,
        dispose: ctx.effect(() => () => {
          ports.delete(port)
          unlisten?.()
          for (const id of peer.calls.keys()) cancel(peer, id)
          port.close()
        }),
      }
      ports.set(port, peer)
      try {
        unlisten = listen(port, input => {
          const message = readPortRequest(input)
          if (!message) return peer.dispose()
          if (message.type === 'received') {
            if (peer.pendingEvents) peer.pendingEvents--
            return
          }
          const { id } = message
          if (message.type === 'start') {
            if (peer.calls.has(id)) {
              cancel(peer, id)
              send(port, portMessage.failure(id, 'Duplicate RPC call id.'))
              return
            }
            let args: unknown[]
            try {
              // The binary data already belongs to this side of the port.
              args = copyInput(message.args, false)
            } catch (error) {
              send(port, portMessage.failure(id, error))
              return
            }
            const controller = new AbortController()
            const call: Call = {
              controller,
              frames: evaluate(invoker, message.route, args, controller),
              waitingForPull: false,
            }
            peer.calls.set(id, call)
            void advance(port, peer, id, call)
          } else if (message.type === 'cancel') {
            cancel(peer, id)
          } else {
            const call = peer.calls.get(id)
            if (call?.waitingForPull) {
              call.waitingForPull = false
              void advance(port, peer, id, call)
            }
          }
        }, peer.dispose)
        port.start()
      } catch {
        peer.dispose()
      }
      return peer.dispose
    },
    emit(topic: string, payload: unknown): void {
      if (!ports.size) return
      const event = portMessage.event(topic, payload)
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
  private attachPort!: (ctx: Context, port: RpcPort, peer?: RpcPeer) => () => void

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
    return this.attachPort(this.ctx, port, peer)
  }
}
