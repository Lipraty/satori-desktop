import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SyncFlag } from '@satoriapp/protocol'
import { SpanList } from '../src/persistence/span.ts'

const row = (seq, syncFlag) => ({ id: String(seq), seq: String(seq), syncFlag })

test('sync restores the local edge on failure and a verified overlap joins the rows', () => {
  const spans = new SpanList([row(4, SyncFlag.OLDEST), row(5, SyncFlag.NEWEST)])
  assert.equal(spans.seek(4n, 'after').type, 'remote')
  spans.replace([row(2, SyncFlag.ISOLATED)])
  const live = spans.seek(2n, 'after')

  const reject = spans.beginSync(live)
  assert.equal(spans.seek(2n, 'after').type, 'sync')
  reject()
  assert.equal(spans.seek(2n, 'after').type, 'local')

  const complete = spans.beginSync(live)
  spans.replace([row(2, SyncFlag.OLDEST), row(3, SyncFlag.SPAN), row(4, SyncFlag.SPAN)])
  complete()
  const merged = spans.seek(2n, 'after')
  assert.deepEqual([merged.type, merged.data.map(row => row.id)], ['local', ['2', '3', '4', '5']])
})

test('an isolated insertion is reachable from both sides without joining adjacent spans', () => {
  const spans = new SpanList([row(1, SyncFlag.ISOLATED), row(3, SyncFlag.ISOLATED)])
  spans.replace([row(2, SyncFlag.ISOLATED)])
  const after = spans.seek(2n, 'after')
  const before = spans.seek(2n, 'before')
  assert.deepEqual([after.data.map(row => row.id), before.data.map(row => row.id)], [['2'], ['2']])
})
