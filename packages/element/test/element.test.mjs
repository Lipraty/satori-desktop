import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { parseInternalUrl, parseMessageContent, sanitizeExternalUrl } from '../src/index.ts'

test('parses mixed Satori message content without altering media and link attributes', () => {
  const elements = parseMessageContent('Hello &amp; welcome <img src="internal:qqnt/42/_tmp/photo.png"/><at id="123" name="Alice"/><quote id="m1"/><a href="https://example.com">Open</a>')
  assert.deepEqual(elements.map(({ type, attrs }) => [type, { ...attrs }]), [
    ['text', { content: 'Hello & welcome ' }],
    ['img', { src: 'internal:qqnt/42/_tmp/photo.png' }],
    ['at', { id: '123', name: 'Alice' }],
    ['quote', { id: 'm1' }],
    ['a', { href: 'https://example.com' }],
  ])
})

test('preserves literal whitespace and does not expand message templates', () => {
  const [before, paragraph] = parseMessageContent('\n  Before {2 + 3}\n<p>\n  Body\n</p>')
  assert.deepEqual([before.attrs.content, paragraph.children[0].attrs.content], ['\n  Before {2 + 3}\n', '\n  Body\n'])
})

test('can parse ordinary messages under a policy that forbids dynamic code generation', () => {
  const entry = new URL('../src/index.ts', import.meta.url).href
  execFileSync(process.execPath, ['--disallow-code-generation-from-strings', '--input-type=module', '--eval', `
    import assert from 'node:assert/strict'
    import { parseMessageContent } from ${JSON.stringify(entry)}
    const [element] = parseMessageContent('<at id="friend"/>')
    assert.equal(element.attrs.id, 'friend')
  `])
})

test('parses internal media URLs and preserves escaped paths and query strings', () => {
  assert.equal(parseInternalUrl('internal:qqnt/42/_tmp/my%20photo.png')?.path, '_tmp/my%20photo.png')
  assert.equal(parseInternalUrl('internal/qqnt/42/_tmp/photo.png?token=a%2Fb&size=2')?.search, '?token=a%2Fb&size=2')
})

test('rejects malformed internal URLs and paths that can change when normalized', () => {
  assert.equal(parseInternalUrl('internal:qqnt//photo.png'), undefined)
  assert.equal(parseInternalUrl('internal:qqnt/42/nested/.%2E/photo.png'), undefined)
  assert.equal(parseInternalUrl('internal:qqnt/42/%252e%252e/photo.png'), undefined)
  assert.equal(parseInternalUrl('internal:qqnt/42/nested%2F..%5Cphoto.png'), undefined)
  assert.equal(parseInternalUrl('internal:qqnt/42/.\t./photo.png'), undefined)
  assert.equal(parseInternalUrl('internal:qqnt/42/photo%00.png'), undefined)
})

test('normalizes only absolute HTTP and HTTPS links', () => {
  assert.equal(sanitizeExternalUrl('http://EXAMPLE.com:80'), 'http://example.com/')
  assert.equal(sanitizeExternalUrl('HTTPS://Example.com:443/a b?q=one#part'), 'https://example.com/a%20b?q=one#part')
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined)
  assert.equal(sanitizeExternalUrl('//example.com'), undefined)
})
