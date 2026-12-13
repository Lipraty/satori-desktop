import assert from 'node:assert/strict'

async function* readEvents(body) {
  let pending = ''
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    pending += chunk
    let end
    while ((end = pending.indexOf('\n\n')) >= 0) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 2)
      if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6))
    }
  }
}

export function client(url, signal, headers) {
  const request = (path, init) => fetch(url + path, { ...init, headers: { ...headers, ...init?.headers }, signal })
  async function raw(route, payload) {
    const response = await request('/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ route, payload }),
    })
    return [response.status, await response.json()]
  }
  async function call(route, payload) {
    const [, result] = await raw(route, payload)
    assert.equal(result.ok, true, `${route}: ${result.error}`)
    return result.data
  }
  return { request, raw, call, async events() {
    const stream = await request('/rpc/events')
    assert.equal(stream.status, 200)
    return readEvents(stream.body)
  } }
}
