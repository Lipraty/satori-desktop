export interface DesktopBridge {
  call(route: string, payload?: unknown): Promise<unknown>
}

export const DESKTOP_CALL_CHANNEL = 'satori:desktop-call'
export const NATIVE_PICK_FILE_ROUTE = 'native.pickFile'
