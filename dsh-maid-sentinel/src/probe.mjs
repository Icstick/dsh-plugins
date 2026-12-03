// 纯函数：把「探测到的运行时事实」分类成状态。不 import 任何东西，方便单测。
//
// 状态取值（互斥）：
//   ok        —— 压缩服务由 maid 提供（构造器名以 Maid 开头）
//   bypass    —— 压缩服务存在但不是 maid（官方 compaction-basic 占位 / preset realm 遮蔽）
//   absent    —— 没有压缩服务（谁都没接管）
//   stale     —— 压缩服务不是 maid，且 maid 的审计库在本次进程里没被打开（插件根本没装载）
export function classify({ compactionName, prunerName, maidDbTouched } = {}) {
  const c = String(compactionName ?? '')
  const p = String(prunerName ?? '')
  if (!c) {
    return { level: 'error', state: 'absent', detail: 'ctx.compaction 不存在——没有任何压缩服务接管' }
  }
  if (c.startsWith('Maid')) {
    return p.startsWith('Maid')
      ? { level: 'info', state: 'ok', detail: 'compaction+pruner 均由 maid 提供' }
      : { level: 'warn', state: 'ok', detail: 'compaction=maid，但 pruner 不是 maid（' + (p || '空') + '）' }
  }
  if (maidDbTouched === false) {
    return { level: 'error', state: 'stale', detail: 'compaction 由 ' + c + ' 提供，且 maid 本次进程未打开审计库——maid 没装载（bundles 缺失 / import 失败）' }
  }
  return { level: 'error', state: 'bypass', detail: 'compaction 被 ' + c + ' 占用（不是 maid）——maid 被遮蔽或未占位' }
}

export function statusLine({ state, level, detail, versions = {} }) {
  const extra = Object.entries(versions).filter(([, v]) => v).map(([k, v]) => k + '=' + v).join(' ')
  return ['maid-sentinel', 'state=' + state, 'level=' + level, detail, extra].filter(Boolean).join('  ')
}
