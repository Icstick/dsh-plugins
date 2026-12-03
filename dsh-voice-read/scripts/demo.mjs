// 自检脚本：不发声，合成到 wav，验证 SAPI 链路真的能跑。
//   node scripts/demo.mjs [--say "文本"] [--out demo.wav]
import { synthesizeToFile, listVoices } from '../src/speaker.mjs'
import { splitSentences } from '../src/segment.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d }

const text = arg('--say', '这是一次朗读自检。如果这段能合成出来，链路的最后一段就是通的。')
const out = arg('--out', join(mkdtempSync(join(tmpdir(), 'voice-read-')), 'demo.wav'))

const voices = await listVoices()
console.log('voices:', voices.join(' | ') || '(none)')
const sentences = splitSentences(text)
console.log('sentences:', JSON.stringify(sentences))
await synthesizeToFile(sentences.join(' '), out, { rate: 0, voice: arg('--voice', '') })
const { statSync } = await import('node:fs')
console.log('wav:', out, statSync(out).size, 'bytes')
