import { Buffer } from 'node:buffer'
import type { BridgeTransport } from './transport.ts'

const loginTimeout = 5000
const maxQrBytes = 1024 * 1024
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function readQrPng(response: Response) {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!response.body) return
  if (!response.ok || type !== 'image/png') {
    await response.body.cancel()
    return
  }
  let size = 0
  const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > maxQrBytes) throw new Error('QR code too large.')
      controller.enqueue(chunk)
    },
  }))
  const png = Buffer.from(await new Response(bounded).arrayBuffer())
  if (size > pngSignature.length && png.subarray(0, pngSignature.length).equals(pngSignature)) return png
}

export async function loginQr(bridge: BridgeTransport) {
  try {
    const response = await bridge.request('login/qrcode.png', { signal: AbortSignal.timeout(loginTimeout) })
    const png = await readQrPng(response)
    if (png) return { dataUrl: `data:image/png;base64,${png.toString('base64')}` }
  } catch {
    // Do not return upstream errors, which can include the request URL or credentials.
  }
  throw new Error('Could not load a PNG login QR code from the QQNT bridge.')
}

export async function refreshQr(bridge: BridgeTransport) {
  try {
    const response = await bridge.request('login/qrcode/refresh', { method: 'POST', timeout: loginTimeout })
    await response.body?.cancel()
    if (response.ok) return
  } catch {
    // Do not expose request details through RPC.
  }
  throw new Error('Could not refresh the QQNT login QR code.')
}
