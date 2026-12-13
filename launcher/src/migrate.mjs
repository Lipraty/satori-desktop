import { readdir } from 'node:fs/promises'
import { isMap, isSeq, parseDocument } from 'yaml'

const js = 'tag:yaml.org,2002:js'
const renamed = new Map([
  ['@satoriapp/im-server', '@satoriapp/im'],
  ['@satoriapp/im-server/media', '@satoriapp/im-storage'],
  ['@satoriapp/im-server/sqlite', '@cordisjs/database-sqlite'],
  ['@satoriapp/rpc/server', '@satoriapp/rpc'],
])

function enabled(entry) {
  const disabled = entry.get('disabled', true)
  return disabled?.tag === js ? `!(${disabled.value})` : !entry.get('disabled')
}

function condition(document, value) {
  const node = document.createNode(value)
  if (typeof value === 'string') node.tag = js
  return node
}

function migrateRpc(entry) {
  for (const key of ['inject', 'intercept', 'isolate']) {
    const field = entry.get(key, true)
    if (key === 'inject' && isSeq(field)) {
      const services = new Set(field.items.map(item => item.value))
      field.items = field.items.filter(item => {
        if (item.value !== 'rpcServer' && item.value !== 'rpcClient') return true
        if (services.has('rpc')) return false
        item.value = 'rpc'
        services.add('rpc')
        return true
      })
    } else if (isMap(field)) {
      for (const old of ['rpcServer', 'rpcClient']) {
        if (!field.has(old)) continue
        if (!field.has('rpc')) field.set('rpc', field.get(old, true))
        field.delete(old)
      }
    }
  }
}

export async function legacyVersion(home) {
  const names = await readdir(home)
  const stamps = names.map(name => /^satori\.yml\.preset-v(\d+)$/.exec(name)).filter(Boolean)
  if (stamps.length) return Math.max(...stamps.map(match => Number(match[1])))
  return names.includes('.satori-preset.json') || names.includes('.satori-migrate') ? 0 : 6
}

// Preserve the membership of retired groups, independently of today's preset.
const legacyGroups = {
  '@satoriapp/group-server': [
    { id: 'satori', name: '@satorijs/core', inject: ['std:http'] },
    { id: 'database', name: '@cordisjs/database' },
    { id: 'sqlite', name: '@cordisjs/database-sqlite', config: { path: 'im.sqlite' } },
    { id: 'im', name: '@satoriapp/im' },
    { id: 'im-storage', name: '@satoriapp/im-storage' },
  ],
  '@satoriapp/group-client': [
    { id: 'rpc', name: '@satoriapp/rpc' },
    { id: 'ui', name: '@satoriapp/ui/server' },
    { id: 'chat', name: '@satoriapp/chat' },
  ],
}

// Only the new project's staging area is written. The previous manifest and
// its preset stamps remain available to the launcher's normal rollback path.
export function migrateConfig(source, root, { version = 6, seeded = version > 0, bootstrapped = false } = {}) {
  const document = parseDocument(source)
  if (document.errors.length || !isSeq(document.contents)) throw new Error('Repair the application configuration before migrating.')
  const owner = root.contents?.items?.find(item => isMap(item) && item.get('name') === '@satoriapp/config')
  const pages = { network: [], settings: [] }
  const ids = new Set()
  const names = new Set()
  let changed = version < 6
  let ui, web
  let http = false

  function visit(list, parent = true, legacy = seeded) {
    const chat = list.items.find(item => isMap(item) && item.get('name') === '@satoriapp/chat')
    const person = list.items.find(item => isMap(item) && item.get('name') === '@satoriapp/chat/person')
    if (person) {
      if (!chat) {
        person.set('name', '@satoriapp/chat')
        person.setIn(['config', 'chat'], false)
      } else {
        const showChat = enabled(chat)
        const showPerson = enabled(person)
        if (showChat !== showPerson) {
          chat.delete('disabled')
          if (showChat !== true) chat.setIn(['config', 'chat'], condition(document, showChat))
          if (showPerson !== true) chat.setIn(['config', 'person'], condition(document, showPerson))
        }
      }
      changed = true
    } else if (chat && legacy && !chat.hasIn(['config', 'person'])) {
      chat.setIn(['config', 'person'], false)
      changed = true
    }

    list.items = list.items.filter(entry => {
      if (!isMap(entry)) return true
      if (entry === person && chat) return false
      let name = entry.get('name')
      // Preserve conditions as expressions. Only Cordis evaluates them.
      const own = enabled(entry)
      const active = parent === true ? own : own === true ? parent : !parent || !own ? false : `${parent} && ${own}`
      if (name === '@satoriapp/ui/shell' || name === '@satoriapp/desktop' || name === '@satoriapp/web') {
        if (name === '@satoriapp/web') {
          web = entry
          http = active
        }
        changed = true
        return false
      }
      if (name === '@satoriapp/ui/server') ui = entry
      const preset = Object.hasOwn(legacyGroups, name) && name
      if (preset) {
        const id = entry.get('id') ?? (preset === '@satoriapp/group-client' ? 'client' : 'local')
        const members = document.createNode(legacyGroups[preset].map(item => ({ ...item, id: `${id}:${item.id}` })))
        members.tag = 'tag:yaml.org,2002:raw'
        entry.set('config', members)
        name = '@cordisjs/group'
        changed = true
      }
      const client = !bootstrapped && entry.get('package') === '@satoriapp/group-client'
      if (client) seeded = true
      for (const key of ['from', 'package']) {
        if (!Object.hasOwn(legacyGroups, entry.get(key))) continue
        entry.delete(key)
        changed = true
      }
      const config = entry.get('config', true)
      if (version < 5) migrateRpc(entry)
      if (version < 4) {
        if (name === '@satoriapp/satori') return false
        name = renamed.get(name) ?? name
      }
      if (name === '@satoriapp/im/sqlite') {
        name = '@cordisjs/database-sqlite'
        changed = true
      }
      if (version < 2) {
        if (name === '@satorijs/adapter-crossgram-qqnt') name = '@satoriapp/adapter-crossgram-qqnt'
        if (name === '@satoriapp/im' && isMap(config)) config.delete('peer')
        if (name === '@cordisjs/database-sqlite') {
          if (isMap(config)) {
            config.delete('wal')
            if (!config.has('path') && config.has('filename')) config.set('path', config.get('filename', true))
            config.delete('filename')
          }
          if (!entry.hasIn(['config', 'path'])) {
            if (isMap(config)) config.set('path', 'im.sqlite')
            else if (entry.get('config') == null) entry.set('config', document.createNode({ path: 'im.sqlite' }))
          }
        }
      }
      if (name !== entry.get('name')) entry.set('name', name)
      ids.add(entry.get('id'))
      names.add(name)
      if (name === '@cordisjs/group' && isSeq(config)) {
        if (preset === '@satoriapp/group-client') {
          pages.network.push(active)
          pages.settings.push(active)
        }
        visit(config, active, !preset && (legacy || client))
      } else if (owner && (name === '@satoriapp/settings' || name === '@satoriapp/network' || name === '@satoriapp/network/page')) {
        pages[name === '@satoriapp/settings' ? 'settings' : 'network'].push(active)
        changed = true
        return false
      }
      return true
    })
  }
  visit(document.contents)
  if (bootstrapped && !changed) return source
  if (owner) for (const [page, choices] of Object.entries(pages)) {
    if (owner.hasIn(['config', page]) || choices.includes(true)) continue
    if (choices.length || seeded) owner.setIn(['config', page], condition(root, choices.filter(Boolean).join(' || ') || false))
  }

  function add(base, name, desktop = false) {
    if (names.has(name)) return
    let id = base
    for (let suffix = 2; ids.has(id); suffix++) id = `${base}-${suffix}`
    ids.add(id)
    const entry = document.createNode({ id, name })
    if (desktop) entry.set('disabled', condition(document, '!process.versions.electron'))
    document.contents.add(entry)
    return entry
  }
  if (version < 2) {
    if (names.has('@cordisjs/database-sqlite')) add('database', '@cordisjs/database')
    add('rpc', '@satoriapp/rpc')
  }
  if (web || version < 2) ui ??= add('ui-server', '@satoriapp/ui/server')
  const options = web?.get('config', true)
  if (isMap(options)) for (const { key, value } of options.items) ui.setIn(['config', key.value], value)
  // An existing listener may serve SP alone. Don't publish RPC just because UI is installed.
  if (ui && http !== true && (web || bootstrapped || seeded || version < 2)) {
    ui.setIn(['config', 'http'], condition(document, http))
    changed = true
  }
  if (!version) {
    add('chat', '@satoriapp/chat')
    add('qqnt-login', '@satoriapp/adapter-crossgram-qqnt/login')
  }
  if (version < 6) {
    add('electron', '@satoriapp/electron', true)
    add('ipc', '@satoriapp/rpc-ipc', true)
  }
  return changed ? document.toString() : source
}
