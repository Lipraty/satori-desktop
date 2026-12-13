const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { Bot, Context, Universal } = require('koishi')
const Http = require('@koishijs/plugin-http').default
const Server = require('@koishijs/plugin-server').default
const SatoriServer = require('@koishijs/plugin-server-satori').default

const peer = { id: 'peer', name: 'Local Peer' }
const channel = { id: 'echo', type: Universal.Channel.Type.DIRECT, name: 'Local Echo' }

class EchoBot extends Bot {
  history = []

  constructor(ctx) {
    super(ctx, {}, 'local-echo')
    this.user = { id: 'echo-bot', name: 'Echo Bot' }
    this.online()
  }

  async getGuildList() {
    return { data: [] }
  }

  async createDirectChannel(userId) {
    if (userId !== peer.id)
      throw new Error('Unknown echo peer.')
    return channel
  }

  async getChannel(channelId) {
    if (channelId !== channel.id)
      throw new Error('Unknown echo channel.')
    return channel
  }

  async getMessageList(channelId, next, direction = 'before', limit = 50, order = 'asc') {
    await this.getChannel(channelId)
    if (direction !== 'before')
      throw new Error('The echo fixture only supports backward pagination.')
    const end = next == null ? this.history.length : Number(next)
    if (!Number.isSafeInteger(end) || end < 0 || end > this.history.length)
      throw new Error('Invalid echo history cursor.')
    const start = Math.max(0, end - Math.max(1, Math.min(limit, 50)))
    const data = this.history.slice(start, end)
    if (order === 'desc') data.reverse()
    return start ? { data, next: String(start), prev: String(start) } : { data }
  }

  async createMessage(channelId, content) {
    const channel = await this.getChannel(channelId)
    const timestamp = Date.now()
    const sent = { id: randomUUID(), channel, user: this.user, content, createdAt: timestamp }
    const reply = {
      id: randomUUID(), channel, user: peer, createdAt: timestamp, content: 'Echo: ' + content,
    }
    const session = this.session({ type: 'message-created', channel, user: peer, timestamp, message: { ...reply } })
    session.content = reply.content
    reply.content = session.content
    // Persist both messages before notifying SP clients; events only invalidate their view.
    this.history.push(sent, reply)
    this.dispatch(session)
    return [sent]
  }
}

async function startFixture({ port = 0, token } = {}) {
  const host = '127.0.0.1'
  const path = '/satori'
  const app = new Context()
  app.plugin(Http)
  app.plugin(Server, { host })
  app.plugin(SatoriServer, { path, token })
  app.plugin(EchoBot)
  try {
    await app.start()
    // The Koishi HTTP plugin treats port 0 as disabled. Bind its own server to let Node choose a test port.
    const http = app.server._http
    const listening = once(http, 'listening')
    http.listen(port, host)
    await listening
    return { url: 'http://' + host + ':' + http.address().port + path, stop: () => app.stop() }
  } catch (error) {
    await app.stop()
    throw error
  }
}

module.exports = { startFixture }

if (require.main === module) {
  const port = Number(process.env.PORT ?? 5140)
  const token = process.env.SATORI_TOKEN ?? 'sad-local-test'
  startFixture({ port, token }).then(({ url, stop }) => {
    const shutdown = () => { void stop() }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    console.log('Koishi SP: ' + url)
  }).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
