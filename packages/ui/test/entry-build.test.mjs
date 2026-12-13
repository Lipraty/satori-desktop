import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { buildUiEntries, buildWeb } from '@satoriapp/ui/build'
import { readUiEntryAssets } from '../src/entry-assets.ts'

test('shared WebUI document loads separately built entries on the same ESM runtime', async t => {
  const root = await mkdtemp(join(tmpdir(), 'satori-ui-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = join(root, 'plugin')
  await mkdir(pkg)
  const sharedImports = `
    import { ref } from 'vue';
    import { Context } from 'cordis';
    import { useContext } from '@satoriapp/ui';`
  const pixel = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
  await Promise.all([
    writeFile(join(root, 'fixture-host.js'), `${sharedImports} globalThis.host = { ref, Context, useContext };`),
    writeFile(join(pkg, 'entry.js'), `${sharedImports} import './style.css'; export default { ref, Context, useContext };`),
    writeFile(join(pkg, 'profile.js'), `export default () => import('./chunk.js');`),
    writeFile(join(pkg, 'chunk.js'), `export const ok = true;`),
    writeFile(join(pkg, 'style.css'), `.plugin { background: url('./pixel.svg?no-inline'); }`),
    writeFile(join(pkg, 'pixel.svg'), pixel),
  ])
  const output = join(root, 'web')
  await Promise.all([
    buildWeb(output),
    buildUiEntries({ root: pkg, entries: { index: 'entry.js', person: 'profile.js' } }),
  ])
  const html = await readFile(join(output, 'index.html'), 'utf8')
  const importMap = html.match(/<script type="importmap">(.*?)<\/script>/s)[1]
  const hash = createHash('sha256').update(importMap).digest('base64')
  assert.ok(html.includes(`script-src 'self' 'sha256-${hash}'`))
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('type="importmap"')
    && html.indexOf('type="importmap"') < html.indexOf('type="module"'))
  const { imports } = JSON.parse(importMap)
  const entryUrl = pathToFileURL(join(pkg, 'dist/index.js'))
  const profileUrl = new URL('person.js', entryUrl)
  const entry = readUiEntryAssets(entryUrl)
  const profile = readUiEntryAssets(profileUrl)
  assert.ok(!profile.files.has(entry.entry))
  const [css] = entry.css
  const stylesheet = entry.files.get(css).toString()
  const pixelPath = stylesheet.match(/url\(([^)]+)\)/)[1].replace(/["']/g, '')
  const pixelAsset = new URL(pixelPath, `https://fixture.test/${css}`)
  assert.equal(entry.files.get(pixelAsset.pathname.slice(1)).toString(), pixel)

  // Evaluate without Node's process global masking browser runtime failures.
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(`
    import { readFileSync } from 'node:fs';
    import { createContext, SourceTextModule } from 'node:vm';
    import { parentPort, workerData } from 'node:worker_threads';
    const { base, imports, host, entry, profile } = workerData;
    const context = createContext({});
    const modules = new Map();
    function load(url) {
      if (!modules.has(url)) modules.set(url, new SourceTextModule(readFileSync(new URL(url), 'utf8'), {
        context, identifier: url,
        importModuleDynamically: (name, from) => evaluate(link(name, from)),
      }));
      return modules.get(url);
    }
    function link(name, from) {
      return load(Object.hasOwn(imports, name)
        ? new URL('.' + imports[name], base).href : new URL(name, from.identifier).href);
    }
    async function evaluate(module) {
      if (module.status === 'unlinked') await module.link(link);
      if (module.status === 'linked') await module.evaluate();
      return module;
    }
    await evaluate(load(host));
    const plugin = (await evaluate(load(entry))).namespace.default;
    const loadProfile = (await evaluate(load(profile))).namespace.default;
    parentPort.postMessage({
      shared: Object.fromEntries(Object.entries(plugin).map(([name, value]) => [name, value === context.host[name]])),
      profile: { ...await loadProfile() },
    });
  `)}`), {
    execArgv: ['--experimental-vm-modules'],
    workerData: {
      base: pathToFileURL(`${output}/`).href, imports,
      host: pathToFileURL(join(root, 'fixture-host.js')).href,
      entry: entryUrl.href,
      profile: profileUrl.href,
    },
  })
  t.after(() => worker.terminate())
  const [result] = await once(worker, 'message')
  assert.deepEqual(result, { shared: { ref: true, Context: true, useContext: true }, profile: { ok: true } })
})
