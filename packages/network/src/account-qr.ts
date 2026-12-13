export interface NetworkLoginQr {
  read(id: string, sn: number): Promise<{ dataUrl: string }>
  refresh(id: string, sn: number): Promise<void>
}

declare module 'cordis' {
  interface Context {
    networkLoginQr: NetworkLoginQr
  }
}
