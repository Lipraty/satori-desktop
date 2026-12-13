import { Service, type Context } from 'cordis'
import { shell } from 'electron'

declare module 'cordis' {
  interface Context {
    'electron:shell': ElectronShell
  }
}

export class ElectronShell extends Service {
  static inject = ['electron:app']

  constructor(ctx: Context) {
    super(ctx, 'electron:shell')
  }

  async openExternal(url: string): Promise<void> {
    const target = typeof url === 'string' && URL.parse(url)
    if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:'))
      throw new TypeError('Electron can only open external HTTP and HTTPS URLs.')
    await shell.openExternal(target.href)
  }
}
