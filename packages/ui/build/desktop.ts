import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import type { Context } from 'cordis'
import { createServer as createViteServer } from 'vite'
import { renderDocument, sharedModule } from './index.ts'
import { bundleOptions, shared } from './options.ts'

export async function createDesktopRenderer(ctx: Context) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const entries = new Map([['browser', '/ui/browser.ts']])
  const modules = new Map<string, string>()
  for (const [name, file] of Object.entries(shared)) {
    const path = `/_sad-runtime/${file}.js`
    entries.set(file, path)
    modules.set(path, sharedModule(name))
  }

  // Only the HMR socket is public on loopback. Module requests go through sad-ui://app.
  const host = '127.0.0.1'
  const key = crypto.randomUUID()
  const server = createServer()
  ctx.effect(() => () => { server.close() })
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing desktop HMR address.')
  const { port } = address
  const vite = await createViteServer({
    root, configFile: false, publicDir: false, appType: 'custom',
    resolve: { ...bundleOptions.resolve, tsconfigPaths: true },
    optimizeDeps: { entries: ['ui/browser.ts', 'ui/index.ts'], exclude: ['@satoriapp/ui', '@satoriapp/rpc'] },
    server: {
      middlewareMode: true, cors: false, forwardConsole: false, ws: { server, host, clientPort: port },
      fs: { allow: [join(root, 'ui')] },
    },
    plugins: [vue(), tailwindcss(), {
      name: 'sad:desktop-runtime',
      resolveId(id) { if (modules.has(id)) return id },
      load(id) { return modules.get(id) },
    }],
  })
  ctx.effect(() => () => vite.close())
  server.on('request', (req, res) => {
    if (req.headers['x-sad-renderer'] !== key) return res.writeHead(404).end()
    vite.middlewares(req, res)
  })
  const html = await renderDocument(entries, [], `ws://${host}:${port}`)
  return async (url: URL, request: Request) => {
    if (url.pathname === '/index.html') return new Response(request.method === 'HEAD' ? null : html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })
    return fetch(`http://${host}:${port}${url.pathname}${url.search}`, {
      headers: { 'x-sad-renderer': key }, method: request.method, signal: request.signal, redirect: 'error',
    })
  }
}
