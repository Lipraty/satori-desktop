import Http from '@cordisjs/http'
import Server from '@cordisjs/server'
import CrossgramQqntBot from '@satoriapp/adapter-crossgram-qqnt'
import Satori, { Context } from '@satorijs/core'
import SatoriServer from '@satorijs/plugin-server'

const ctx = new Context()
let disposed = false
async function dispose() {
  if (disposed) return
  disposed = true
  await ctx.fiber.dispose()
}

try {
  await ctx.use(Http)
  await ctx.use(Server, { host: '127.0.0.1', port: Number(process.env.SATORI_PORT ?? 0) })
  await ctx.use(Satori)
  const gateway = await ctx.use(SatoriServer, { token: process.env.SATORI_TOKEN, webhooks: [] })
  await ctx.use(CrossgramQqntBot, {
    endpoint: process.env.QQNT_BRIDGE_URL,
    token: process.env.QQNT_BRIDGE_TOKEN,
  })
  console.log(`SAD_SP_URL=${gateway.url}`)
  process.once('SIGINT', dispose)
  process.once('SIGTERM', dispose)
} catch (error) {
  await dispose()
  throw error
}
