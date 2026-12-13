import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const data = mkdtempSync(join(tmpdir(), 'satori-electron-lifecycle-'))
try {
  const result = spawnSync(electron, [fileURLToPath(new URL('main.mjs', import.meta.url)), '--user-data-dir=' + join(data, 'home')], {
    stdio: 'inherit',
    timeout: 20_000,
  })
  if (result.error)
    throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(data, { recursive: true, force: true })
}
