import { parse } from '@satorijs/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeMessage } from '../src/messages/codec.ts'

test('preserves QQ faces and forwarded previews as Satori elements', () => {
  const message = decodeMessage({ selfId: 'u_self' }, {
    id: 'm1', conversationId: 'u_sender', senderId: 'u_sender', timestamp: 1730000000,
    parts: [
      { type: 'text', text: '🌟 [Smile]!', entities: [{ type: 'qq-face', offset: 3, length: 7, faceId: '14', faceType: 1 }] },
      { type: 'multi-forward', title: 'Chat history', preview: 'Name: <hello> & goodbye' },
    ],
  })
  assert.deepEqual(parse(message.content).map(({ type, attrs }) => ({ type, ...attrs })), [
    { type: 'text', content: '🌟 ' },
    { type: 'qqnt:face', id: '14', name: '[Smile]' },
    { type: 'text', content: '!' },
    { type: 'qqnt:forward', title: 'Chat history', preview: 'Name: <hello> & goodbye' },
  ])
})
