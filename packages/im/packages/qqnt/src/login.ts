import type { QQNTBot } from '@satoriapp/adapter-crossgram-qqnt'

export async function getLoginQr(bot: QQNTBot) {
  try {
    const response = await bot.internal.getLoginQr()
    if (response.ok && response.body && response.headers.get('content-type')?.split(';')[0] === 'image/png') {
      const chunks: Uint8Array[] = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.length
        if (length > 1024 * 1024) throw new Error('QR code too large.')
        chunks.push(chunk)
      }
      const png = Buffer.concat(chunks)
      if (length > 8 && png.readBigUInt64BE() === 0x89504e470d0a1a0an) return { dataUrl: `data:image/png;base64,${png.toString('base64')}` }
    } else {
      await response.body?.cancel()
    }
  } catch {
    // Never expose bridge request details to the UI.
  }
  throw new Error('QQNT login QR code unavailable.')
}

export async function refreshLoginQr(bot: QQNTBot) {
  try {
    await bot.internal.refreshLoginQr()
  } catch {
    throw new Error('Could not refresh the QQNT login QR code.')
  }
}
