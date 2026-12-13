import { Service, type Context } from 'cordis'
import { dialog, type WebContents } from 'electron'

declare module 'cordis' {
  interface Context {
    'electron:dialog': ElectronDialog
  }
}

export class ElectronDialog extends Service {
  static inject = ['electron:windows']

  constructor(ctx: Context) {
    super(ctx, 'electron:dialog')
  }

  openFile(source: WebContents) {
    const owner = this.ctx.electron.windows.ownerOf(source)
    if (!owner) throw new Error('Electron dialog requested by an unowned window.')
    return dialog.showOpenDialog(owner, { properties: ['openFile'] })
  }
}
