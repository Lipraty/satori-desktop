import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from 'cordis'
import Rpc, {
  decodeJson, decodeMultipart, encodeEvent, encodeFrame, encodeJson, encodeRequest, evaluate, observable,
  parseRpc, portMessage, readEvent, readFrames, readPortRequest, RpcCall,
} from '@satoriapp/rpc'

test('RPC dispatches only business arguments and binds the evaluation context separately', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Rpc)
  const calls = []
  ctx.rpc.handle('list', function (...args) {
    assert.ok(this.signal instanceof AbortSignal)
    assert.equal(this.peer.local, true)
    calls.push(args)
    return args.length
  })
  assert.equal(await ctx.rpc.call('list'), 0)
  assert.equal(await ctx.rpc.call('list', [1, 2]), 1)
  assert.equal(await ctx.rpc.call('list', 'channel', undefined, 'before', 50, null, undefined), 6)
  assert.deepEqual(calls, [[], [[1, 2]], ['channel', undefined, 'before', 50, null, undefined]])
})

test('JSON preserves undefined argument positions without changing nested JSON values', () => {
  const body = encodeRequest('list', [undefined, null, [undefined], { key: undefined }, undefined], 0, 0)
  const input = JSON.parse(body)
  assert.deepEqual(input, { route: 'list', args: [null, null, [null], {}, null], undefined: [0, 4] })
  assert.deepEqual(parseRpc(input).args, [undefined, null, [null], {}, undefined])
  assert.deepEqual(JSON.parse(encodeRequest('empty', [], 0, 0)), { route: 'empty', args: [] })
  assert.throws(() => parseRpc({ route: 'list', payload: [] }))
  for (const positions of [[-1], [1], [0, 0], ['0']]) {
    assert.throws(() => parseRpc({ route: 'list', args: [null], undefined: positions }))
  }
  assert.throws(() => parseRpc({ route: 'list', args: [42], undefined: [0] }))
})

test('mRPC JSON escapes only strings that collide with bigint literals', () => {
  const values = [0n, -42n, 114514n, '114514n', '114514nn', '-42n', '0nnn']
  const text = ['114514', '001n', '-0n', '+1n', '1.2n', '1e3n', 'hello', '1n\n']
  const body = encodeRequest('42n', [values, text, undefined, { '1n': 1n }], 0, 0)
  assert.deepEqual(JSON.parse(body).args, [
    ['0n', '-42n', '114514n', '114514nn', '114514nnn', '-42nn', '0nnnn'], text, null, { '1n': '1n' },
  ])
  assert.deepEqual(parseRpc(decodeJson(body)), { route: '42n', args: [values, text, undefined, { '1n': 1n }] })
  const permissions = (1n << 100n) + 1n
  assert.equal(decodeJson(encodeJson(permissions)), permissions)
  const event = encodeEvent('42n', { permissions, content: '42n' })
  assert.deepEqual(readEvent(event.slice('data: '.length)), { topic: '42n', payload: { permissions, content: '42n' } })
})

test('bigint survives native RPC and JSON replay of Muon deltas', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.use(Rpc)
  const permissions = (1n << 60n) + 1n
  ctx.rpc.handle('roles', function* (value) {
    const role = observable({ permissions: 0n, name: '1n' })
    yield role
    role.permissions = value
    role.name = '2n'
    return role
  })
  const expected = { permissions, name: '2n' }
  assert.deepEqual(await ctx.rpc.call('roles', permissions), expected)
  const controller = new AbortController()
  let body = ''
  for await (const frame of evaluate(ctx.rpc, 'roles', [permissions], controller)) {
    body += encodeFrame(frame, 4096, controller).data
  }
  const frames = []
  await readFrames(new Response(body).body, 4096, frame => {
    frames.push(frame)
    return frame.type !== 'return'
  })
  assert.deepEqual(frames.map(frame => frame.type), ['value', 'delta', 'return'])
  const replay = new RpcCall({
    start(route, args, receive) {
      frames.forEach(receive)
      return () => {}
    },
  }, 'roles')
  assert.deepEqual(await replay, expected)
})

test('multipart paths start at args and do not overlap undefined arguments', async () => {
  const data = Uint8Array.of(1, 2).buffer
  const args = [data, undefined, { data, permissions: -42n, name: '-42n' }, null]
  const form = encodeRequest('upload', args, 2, 4)
  assert.deepEqual(JSON.parse(form.get('binaries')), [['args', '0'], ['args', '2', 'data']])
  assert.deepEqual(await decodeMultipart(form, 1024, 2, 4), { route: 'upload', args })
  form.set('binaries', JSON.stringify([['args', '1'], ['args', '2', 'data']]))
  await assert.rejects(decodeMultipart(form, 1024, 2, 4), /Invalid RPC binary envelope/)
})

test('MessagePort requires an argument list and preserves undefined natively', () => {
  const request = portMessage.start(1, 'list', ['channel', undefined, null])
  assert.deepEqual(readPortRequest(structuredClone(request)), {
    type: 'start', id: 1, route: 'list', args: ['channel', undefined, null],
  })
  assert.equal(readPortRequest({ type: 'start', id: 1, route: 'list', payload: [] }), undefined)
})
