import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocateSeq, decodeSeq, encodeSeq } from '../src/sequence.ts'

test('seq packs a 42-bit Unix timestamp and 12-bit sequence without losing precision', () => {
  const timestamp = 2 ** 42 - 1
  const seq = encodeSeq(timestamp, 4095)
  assert.equal(seq, (1n << 54n) - 1n)
  assert.deepEqual(decodeSeq(seq), { timestamp, sequence: 4095 })
})

test('allocation anchors isolated messages and spaces chronological neighbors', () => {
  assert.equal(allocateSeq(50), 206848n)
  const neighbor = encodeSeq(50, 2048)
  assert.equal(allocateSeq(51, { side: 'left', seq: neighbor }), 208896n)
  assert.equal(allocateSeq(49, { side: 'right', seq: neighbor }), 204799n)
})

test('allocation carries and borrows at sequence boundaries and orders skewed timestamps', () => {
  const left = encodeSeq(50, 4095)
  const right = encodeSeq(50, 0)
  assert.equal(allocateSeq(49, { side: 'left', seq: left }), 208896n)
  assert.equal(allocateSeq(51, { side: 'right', seq: right }), 204799n)
})
