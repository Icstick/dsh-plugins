// test/m9-doctrine.test.mjs — M9：压缩准则（doctrine）只作用于 maid 自持的摘要调用
//
// 守护两点：
//  - doctrine 默认开、关掉时**逐字**回到官方指令（可分离回滚，不是「差不多」）；
//  - 指令确实进了摘要调用的 user message，而不是只存在于常量里。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COMPACTION_INSTRUCTION,
  COMPRESSION_DOCTRINE,
  buildSummarizationInstruction,
  maidSummarizeWithLlm,
} from '../../src/context-maid/maid-summarizer.mjs'

test('默认指令 = 官方指令 + doctrine（叠加不替换）', () => {
  const text = buildSummarizationInstruction()
  assert.ok(text.startsWith(COMPACTION_INSTRUCTION), '官方 8 段模板必须逐字保留在最前面')
  assert.ok(text.includes(COMPRESSION_DOCTRINE), 'doctrine 必须整段附加在后面')
  assert.ok(text.includes('ALWAYS KEEP'), '保留清单要在（判据本身）')
})

test('doctrine:false 逐字等于官方指令', () => {
  assert.equal(buildSummarizationInstruction({ doctrine: false }), COMPACTION_INSTRUCTION)
})

test('maidSummarizeWithLlm 把组装好的指令放进 user message', async () => {
  async function capture(opts) {
    let captured
    const ctx = {
      llm: {
        // eslint-disable-next-line require-yield
        async *stream(options) { captured = options },
      },
    }
    await assert.rejects(
      maidSummarizeWithLlm(ctx, { provider: 'p', model: 'm' }, { messages: [] }, { session: { id: 's1' } }, undefined, opts),
      /no text summary content/,
    )
    return captured.messages.at(-1)
  }

  const withDoctrine = await capture({})
  assert.equal(withDoctrine.content[0].text, buildSummarizationInstruction())
  assert.ok(withDoctrine.content[0].text.length > COMPACTION_INSTRUCTION.length)

  const withoutDoctrine = await capture({ doctrine: false })
  assert.equal(withoutDoctrine.content[0].text, COMPACTION_INSTRUCTION)
})
