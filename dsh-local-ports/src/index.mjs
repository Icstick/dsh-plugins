// dsh-local-ports —— 包根入口。
// 本包不用 "." 这个 entry：两条功能各自走子路径 entry（见 cordis.patch.yml）：
//   dsh-local-ports/diag    → dsh-diag-port   的替代
//   dsh-local-ports/resume  → dsh-resume-agent 的替代
// 保留这个文件是为了 satisfy exports["."]，并给误用一个说得清的错误。

export const name = 'dsh-local-ports'

export function apply () {
  throw new Error(
    'dsh-local-ports 不通过包根装载：请在 cordis.patch.yml 里用子路径 entry ' +
    '(dsh-local-ports/diag 与 dsh-local-ports/resume)，entry id 沿用 dsh-diag-port / dsh-resume-agent。'
  )
}

export default { name, apply }
