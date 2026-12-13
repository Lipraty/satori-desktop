export const UI_SCHEME = 'sad-ui'
export const UI_HOST = 'app'
export const UI_DOCUMENT = `${UI_SCHEME}://${UI_HOST}/index.html`
export const MEDIA_SCHEME = 'sad-media'
export const MEDIA_BASE = `${MEDIA_SCHEME}://local/internal/`

export const DESKTOP_SCHEMES = [
  { scheme: UI_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]
