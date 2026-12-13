import { Service, type Context } from 'cordis'
import { BrowserWindow, dialog, type MessageBoxOptions, type MessageBoxReturnValue, type OpenDialogOptions, type OpenDialogReturnValue, type SaveDialogOptions, type SaveDialogReturnValue, type WebContents } from 'electron'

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

  private owner(source?: WebContents): BrowserWindow {
    const { windows } = this.ctx.electron
    if (source) {
      if (windows.isOwnedWebContents(source))
        return BrowserWindow.fromWebContents(source)!
      throw new Error('Electron dialog requested by an unowned window.')
    }
    const focused = BrowserWindow.getFocusedWindow()
    const window = focused && windows.get(focused.id) || windows.list()[0]
    if (!window)
      throw new Error('Electron dialog requires an owned window.')
    return window
  }

  openFile(options: OpenDialogOptions = { properties: ['openFile'] }, source?: WebContents): Promise<OpenDialogReturnValue> {
    return dialog.showOpenDialog(this.owner(source), options)
  }

  saveFile(options: SaveDialogOptions = {}, source?: WebContents): Promise<SaveDialogReturnValue> {
    return dialog.showSaveDialog(this.owner(source), options)
  }

  messageBox(options: MessageBoxOptions, source?: WebContents): Promise<MessageBoxReturnValue> {
    return dialog.showMessageBox(this.owner(source), options)
  }
}
