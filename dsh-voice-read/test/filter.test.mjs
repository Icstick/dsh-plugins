
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantTextOf } from '../src/index.mjs'

test('只念 text 块，不念思维链', () => {
  const ev = { data: { message: { content: [
    { type: 'reasoning', text: '我在想这件事该怎么做……' },
    { type: 'text', text: '这是要读出来的正文。' },
    { type: 'tool-call', name: 'run_code', arguments: '{}' },
  ] } } }
  const out = assistantTextOf(ev)
  assert.equal(out, '这是要读出来的正文。')
  assert.ok(!out.includes('我在想'))
})

test('只有思维链时返回空', () => {
  const ev = { data: { message: { content: [{ type: 'reasoning', text: '想' }] } } }
  assert.equal(assistantTextOf(ev), '')
})
