// Windows SAPI 朗读后端（离线、零依赖、不联网）。
//
// 选它而不是 Edge/Kokoro：这一版只要「能把字读出来」，不要模型下载、
// 不要云端 API（voice-mode 的 Edge 默认是未公开接口，作者自己也不推荐）。
// 代价是音色一般——先用起来，音色以后换 VITS 只改这个文件。

import { spawn } from 'node:child_process'

const PS_SPEAK = (rate, voice) => [
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  'try { $s.Rate = ' + Number(rate || 0) + ' } catch {}',
  voice ? "try { $s.SelectVoice('" + String(voice).replace(/'/g, "''") + "') } catch { Write-Error ('voice not found: ' + $_) }" : '',
  '$t = [Console]::In.ReadToEnd()',
  'if ($t) { $s.Speak($t) }',
].filter(Boolean).join('; ')

const PS_WAV = (rate, voice, out) => [
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  'try { $s.Rate = ' + Number(rate || 0) + ' } catch {}',
  voice ? "try { $s.SelectVoice('" + String(voice).replace(/'/g, "''") + "') } catch {}" : '',
  "$s.SetOutputToWaveFile('" + String(out).replace(/'/g, "''") + "')",
  '$t = [Console]::In.ReadToEnd()',
  'if ($t) { $s.Speak($t) }',
  '$s.Dispose()',
].filter(Boolean).join('; ')

function runPs(script, text) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    })
    let err = ''
    child.stderr.on('data', (d) => { err += String(d) })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('powershell exit ' + code + ': ' + err.slice(0, 200)))))
    child.stdin.write(text, 'utf8')
    child.stdin.end()
  })
}

const EDGE_SCRIPT = new URL('../scripts/speak_edge.py', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

/**
 * 创建一个可打断的朗读器。cancel() 会杀掉当前子进程。
 * engine:
 *   'sapi' —— 本机 SAPI（离线、零依赖、音色机械）
 *   'edge' —— edge-tts（自然很多，但要联网；走 scripts/speak_edge.py）
 */
export function createSpeaker({ engine = 'sapi', rate = 0, voice = '', edgeVoice = '', edgeRate = '+0%' } = {}) {
  let current = null
  // 降级：edge 依赖网络，失败一次就**粘住**切回 SAPI，避免每句都先等 6 秒再失败。
  let currentEngine = engine === 'edge' ? 'spawn-edge' : 'spawn-sapi'
  const sapiArgs = () => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SPEAK(rate, voice)], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }]
  const edgeArgs = () => ['python', [EDGE_SCRIPT], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, VOICE: edgeVoice || 'zh-CN-XiaoxiaoNeural', RATE: edgeRate } }]
  return {
    speak(text) {
      if (!text) return Promise.resolve()
      const spawnArgs = currentEngine === 'spawn-edge' ? edgeArgs() : sapiArgs()
      return new Promise((resolve, reject) => {
        const child = spawn(spawnArgs[0], spawnArgs[1], spawnArgs[2])
        current = child
        let err = ''
        child.stderr.on('data', (d) => { err += String(d) })
        child.on('error', reject)
        child.on('close', (code) => {
          if (current === child) current = null
          // 被 cancel 杀掉的子进程 exit code 非 0，但那不是错误，是打断
          if (child.__cancelled) return resolve()
          if (code === 0) return resolve()
          if (currentEngine === 'spawn-edge') {
            // 一次失败就降级到 SAPI（本机、离线），并记住这次选择
            currentEngine = 'spawn-sapi'
            const sapi = spawn(...sapiArgs())
            current = sapi
            let e2 = ''
            sapi.stderr.on('data', (d) => { e2 += String(d) })
            sapi.on('error', reject)
            sapi.on('close', (c2) => { if (current === sapi) current = null; c2 === 0 ? resolve() : reject(new Error('edge+sapi failed: ' + err.slice(0, 120) + ' / ' + e2.slice(0, 120))) })
            sapi.stdin.write(text, 'utf8')
            sapi.stdin.end()
            return
          }
          reject(new Error('speak failed (' + code + '): ' + err.slice(0, 200)))
        })
        child.stdin.write(text, 'utf8')
        child.stdin.end()
      })
    },
    cancel() {
      if (current) { current.__cancelled = true; try { current.kill() } catch {} ; current = null }
    },
    close() { this.cancel() },
  }
}

/** 合成到 wav 文件——给「不打扰人」的自检用。 */
export function synthesizeToFile(text, outPath, { rate = 0, voice = '' } = {}) {
  return runPs(PS_WAV(rate, voice, outPath), text)
}

export function listVoices() {
  return new Promise((resolve, reject) => {
    const script = 'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }'
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    child.stdout.on('data', (d) => { out += String(d) })
    child.on('error', reject)
    child.on('close', () => resolve(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)))
  })
}
