import { defineComponent } from 'cordis'
import { ElectronApp } from './main/app.ts'
import { ElectronDialog } from './main/dialog.ts'
import { ElectronIpc } from './main/ipc.ts'
import { ElectronProcess } from './main/process.ts'
import { ElectronProtocol } from './main/protocol.ts'
import { ElectronShell } from './main/shell.ts'
import { ElectronWindows } from './main/windows.ts'

export { ElectronApp, ElectronDialog, ElectronIpc, ElectronProcess, ElectronProtocol, ElectronShell, ElectronWindows }
export type { ElectronAppPaths } from './main/app.ts'
export type { ElectronChild, ElectronForkOptions } from './main/process.ts'
export type { ElectronWindowOptions } from './main/windows.ts'

export interface ElectronIpcRoutes {}
export interface ElectronIpcEvents {}

const ElectronMain = defineComponent({
  name: 'electron',
  async apply(ctx) {
    await Promise.all([
      ctx.use(ElectronApp),
      ctx.use(ElectronWindows),
      ctx.use(ElectronIpc),
      ctx.use(ElectronProcess),
      ctx.use(ElectronProtocol),
      ctx.use(ElectronDialog),
      ctx.use(ElectronShell),
    ])
  },
})

export default ElectronMain
