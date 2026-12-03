// dsh-fleet —— host 半侧
//
// 两件事：
//   1) DSH 起来时跑一次 dsh-boot up（启动探测），进度写 ~/.dsh/dsh-boot.json；
//   2) 在 127.0.0.1:8799 上把「启动进度 + 未读数」合起来卖出去，界面轮询它。
// 服务在宿主进程内跑，不再 spawn 一个 serve —— 少一个进程，也不会 60 秒后自己退出。
// 未读数由心跳（dsh-boot watch）每 2 分钟刷进 ~/.dsh/fleet-state.json。
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-fleet'

const PORT = Number(process.env.DSH_BOOT_PORT || 8799)
const HOME = path.join(os.homedir(), '.dsh')

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(path.join(HOME, file), 'utf8')) } catch { return null }
}

export function apply(ctx) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const boot = path.join(here, 'dsh-boot.mjs')

  // 1) 起一次启动探测（不阻塞；失败不影响 DSH）
  try {
    const child = spawn(process.execPath, [boot, 'up'], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
  } catch (e) { ctx.logger?.warn?.('[dsh-fleet] 启动探测没有起来：' + (e && e.message)) }

  // 2) 进程内小服务
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')
    const body = JSON.stringify({ boot: readJson('dsh-boot.json'), state: readJson('fleet-state.json'), now: Date.now() })
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(body)
  })
  server.on('error', (e) => {
    ctx.logger?.info?.('[dsh-fleet] 8799 已被占用，跳过状态服务：' + (e && e.code))
  })
  server.listen(PORT, '127.0.0.1')
  server.unref?.()
}

// 2026-10-25 合体：作为子路径 entry（dsh-channel/fleet）被加载时，
// DSH loader 要求模块暴露 default 对象（见知识库 wv-20261025-002）。
export default { name, apply }
