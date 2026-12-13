import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'

const databasePath = 'im.sqlite'
const legacyDefaults = [
  { id: 'rpc', name: '@satoriapp/rpc' },
  { id: 'ui-server', name: '@satoriapp/ui/server' },
  { id: 'ui-shell', name: '@satoriapp/ui/shell' },
  { id: 'chat', name: '@satoriapp/chat' },
  { id: 'person', name: '@satoriapp/chat/person' },
  { id: 'qqnt-login', name: '@satoriapp/adapter-crossgram-qqnt/login' },
  { id: 'network', name: '@satoriapp/network' },
  { id: 'settings', name: '@satoriapp/settings' },
]

function missing(error) {
  if (error.code !== 'ENOENT') throw error
}

export async function migrateConfig(path, { desktop = false } = {}) {
  // Include rewrites YAML without comments. Keep the one-time migration stamp
  // next to the manifest so removing an optional declaration stays intentional.
  const stamp = `${path}.preset-v${desktop ? 6 : 5}`
  if (await stat(stamp).catch(missing)) return
  const v5 = desktop && !!await stat(`${path}.preset-v5`).catch(missing)
  const v4 = v5 || !!await stat(`${path}.preset-v4`).catch(missing)
  const v3 = v4 || !!await stat(`${path}.preset-v3`).catch(missing)
  const v2 = v3 || !!await stat(`${path}.preset-v2`).catch(missing)
  const upgraded = v2 || !!await stat(`${path}.preset-v1`).catch(missing)
  const content = await readFile(path, 'utf8').catch(missing)
  if (content !== undefined) {
    const document = parseDocument(content)
    if (document.errors.length || !isSeq(document.contents)) {
      if (desktop) throw new Error('Repair satori.yml before migrating this project.')
      return
    }
    const root = document.contents
    const ids = new Set()
    const names = new Set()
    let changed = false
    let needsModel = false
    const imEntries = []
    let legacyMedia

    function migrateRpcServices(entries) {
      for (const entry of entries.items) {
        if (!isMap(entry)) continue
        if (entry.has('id')) ids.add(entry.get('id'))
        names.add(entry.get('name'))
        for (const fieldName of ['inject', 'isolate', 'intercept']) {
          const field = entry.get(fieldName, true)
          if (fieldName === 'inject' && isSeq(field)) {
            let hasRpc = field.items.some(item => isScalar(item) && item.value === 'rpc')
            for (let i = 0; i < field.items.length;) {
              const item = field.items[i]
              if (!isScalar(item) || (item.value !== 'rpcServer' && item.value !== 'rpcClient')) {
                i++
                continue
              }
              if (hasRpc) field.items.splice(i, 1)
              else {
                item.value = 'rpc'
                hasRpc = true
                i++
              }
              changed = true
            }
          } else if (isMap(field)) {
            for (const legacy of ['rpcServer', 'rpcClient']) {
              if (!field.has(legacy)) continue
              if (!field.has('rpc')) field.set('rpc', field.get(legacy, true))
              field.delete(legacy)
              changed = true
            }
          }
        }
        if (entry.get('name') === '@cordisjs/group') {
          const config = entry.get('config', true)
          if (isSeq(config)) migrateRpcServices(config)
        }
      }
    }

    function migrate(entries) {
      for (let i = 0; i < entries.items.length;) {
        const entry = entries.items[i++]
        if (!isMap(entry)) continue
        const name = entry.get('name')
        if (name === '@satoriapp/satori') {
          entries.items.splice(--i, 1)
          changed = true
          continue
        }
        if (name === '@satoriapp/im-server' || name === '@satoriapp/im-server/sqlite') {
          const replacement = name === '@satoriapp/im-server' ? '@satoriapp/im' : '@satoriapp/im/sqlite'
          entry.set('name', replacement)
          names.add(replacement)
          changed = true
        }
        if (name === '@satoriapp/rpc/server') {
          entry.set('name', '@satoriapp/rpc')
          names.add('@satoriapp/rpc')
          changed = true
          continue
        }
        const config = entry.get('config', true)
        if (name === '@cordisjs/group') {
          if (isSeq(config)) migrate(config)
          continue
        }
        // v2 and v3 have already run the earlier configuration upgrades.
        if (v2) continue
        switch (name) {
          case '@satoriapp/network/page':
            entry.set('name', '@satoriapp/network')
            names.add('@satoriapp/network')
            changed = true
            break
          case '@satorijs/adapter-crossgram-qqnt':
            entry.set('name', '@satoriapp/adapter-crossgram-qqnt')
            changed = true
            break
          case '@satoriapp/im-server/sqlite':
          case '@satoriapp/im/sqlite':
          case '@cordisjs/database-sqlite': {
            needsModel = true
            if (name === '@cordisjs/database-sqlite') {
              // This name used to be intercepted by the host's IM driver.
              entry.set('name', '@satoriapp/im/sqlite')
              names.add('@satoriapp/im/sqlite')
              changed = true
            }
            if (isMap(config) && config.delete('wal')) changed = true
            if (isMap(config) && config.has('filename')) {
              if (!config.has('path')) config.set('path', config.get('filename', true))
              config.delete('filename')
              changed = true
            } else if (name !== '@cordisjs/database-sqlite' && isMap(config) && !config.has('path')) {
              config.set('path', databasePath)
              changed = true
            } else if (name !== '@cordisjs/database-sqlite' && (config === undefined || entry.get('config') === null)) {
              entry.set('config', document.createNode({ path: databasePath }))
              changed = true
            }
            break
          }
          case '@satoriapp/im-server/media':
            if (isMap(config)) legacyMedia ??= config
            entries.items.splice(--i, 1)
            changed = true
            break
          case '@satoriapp/im-server':
          case '@satoriapp/im':
            imEntries.push(entry)
            if (isMap(config) && config.delete('peer')) changed = true
            break
        }
      }
    }

    migrateRpcServices(root)
    if (!v4) migrate(root)
    if (legacyMedia) {
      for (const entry of imEntries) {
        const config = entry.get('config', true) ?? document.createNode({})
        if (!isMap(config) || config.has('media')) continue
        config.set('media', legacyMedia.clone())
        entry.set('config', config)
      }
    }
    function add(id, name, desktopOnly = false) {
      if (names.has(name)) return
      const base = id
      for (let suffix = 2; ids.has(id); suffix++) id = `${base}-${suffix}`
      ids.add(id)
      const item = document.createNode({ id, name })
      if (desktopOnly) {
        const disabled = document.createNode('!process.versions.electron')
        disabled.tag = 'tag:yaml.org,2002:js'
        item.set('disabled', disabled)
      }
      root.add(item)
      changed = true
    }
    if (needsModel) add('database', '@cordisjs/database')
    if (!v2) {
      // Before v2 the host supplied RPC and the UI shell outside the config tree.
      for (const { id, name } of legacyDefaults) {
        if (!upgraded || id === 'rpc' || id === 'ui-server' || id === 'ui-shell') add(id, name)
      }
    }

    // Only old desktop Homes relied on these capabilities outside the tree.
    if (desktop) {
      add('electron', '@satoriapp/electron', true)
      add('ipc', '@satoriapp/rpc-ipc', true)
      add('window', '@satoriapp/desktop', true)
    }

    if (changed) {
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, document.toString(), { mode: 0o600, flag: 'wx' })
        if (await readFile(path, 'utf8') !== content) throw new Error('satori.yml changed during migration.')
        await rename(temporary, path)
      } finally {
        await rm(temporary, { force: true })
      }
    }
  }
  await writeFile(stamp, '', { mode: 0o600, flag: 'wx' }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
}
