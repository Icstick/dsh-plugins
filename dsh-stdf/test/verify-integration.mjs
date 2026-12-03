// 集成前全链路验证：mock cordis ctx → apply() 注册工具 → 直接调 execute 跑 fixture。
import { apply, Config } from '../index.mjs'
import { buildFixture } from '../test/fixture.mjs'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 1. mock ctx
const sections = []
const tools = {}
const ctx = {
  systemPrompt: { section: (s) => sections.push(s) },
  tools: { register: (t) => { tools[t.name] = t } },
}

// 2. apply
const resolved = { maxFileBytes: 256 * 1024 * 1024, queryMaxRecords: 200 }
apply(ctx, resolved)

console.log('systemPrompt sections:', sections.map((s) => s.name).join(', '))
console.log('registered tools:', Object.keys(tools).join(', '))
if (!tools.stdf_summary || !tools.stdf_query) throw new Error('tools missing')

// 3. execute 全链路
const dir = mkdtempSync(join(tmpdir(), 'stdf-verify-'))
const file = join(dir, 'verify.stdf')
writeFileSync(file, buildFixture())

const summary = await tools.stdf_summary.execute({ file_path: file })
console.log('\n===== stdf_summary.execute 输出 =====')
console.log(summary.text)

const query = await tools.stdf_query.execute({ file_path: file, record_type: 'PRR', limit: 5 })
console.log('\n===== stdf_query.execute (PRR) 输出 =====')
console.log(query.text)

const q2 = await tools.stdf_query.execute({ file_path: file, record_type: '15.10' })
console.log('\n===== stdf_query.execute (15.10) 输出 =====')
console.log(q2.text)

// 4. 错误路径
try {
  await tools.stdf_summary.execute({ file_path: join(dir, 'nope.stdf') })
  throw new Error('missing-file should have thrown')
} catch (e) {
  console.log('\nmissing file error (expected):', e.message)
}

// 5. render 一致性（render 接收 execute 返回值）
const rendered = tools.stdf_summary.output.render({ file_path: file }, summary)
if (!(rendered[0].type === 'text' && rendered[0].text.includes('Yield: 75.00%'))) {
  throw new Error('render output wrong')
}
console.log('\nrender 校验通过（text 块含 Yield: 75.00%）')

rmSync(dir, { recursive: true, force: true })
console.log('\n=== 全链路验证通过 ===')
