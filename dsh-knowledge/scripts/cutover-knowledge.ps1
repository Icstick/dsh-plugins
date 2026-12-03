# cutover-knowledge.ps1 —— 把 profile 从 dsh-weaver + dsh-knowledge-recall 切到合体包 dsh-knowledge
# 用法：
#   pwsh -File cutover-knowledge.ps1 -Action status      # 看当前状态
#   pwsh -File cutover-knowledge.ps1 -Action apply       # 改 profile（会先备份）
#   pwsh -File cutover-knowledge.ps1 -Action rollback    # 恢复最近一次 cutover 备份
#   pwsh -File cutover-knowledge.ps1 -Action verify      # 看加载打点有没有出现新包
# 为什么不是热改：实测 bundle 列表变更不触发重载（2026-10-25），必须重启 DSH 才生效。
param(
  [ValidateSet('status','apply','rollback','verify')][string]$Action = 'status',
  [string]$DshHome = (Join-Path $env:USERPROFILE '.dsh')
)
$ErrorActionPreference = 'Stop'
$pj = Join-Path $DshHome 'profiles\desktop\package.json'
$marker = Join-Path $DshHome 'logs\knowledge-bundle-load.jsonl'

function Read-Profile { Get-Content $pj -Raw | ConvertFrom-Json }
function Save-Profile($j) { ($j | ConvertTo-Json -Depth 30) + "`n" | Set-Content $pj -NoNewline -Encoding UTF8 }

switch ($Action) {
  'status' {
    $j = Read-Profile
    $b = @($j.dsh.profile.bundles); $d = @($j.dependencies.PSObject.Properties.Name)
    "bundles=$($b.Count) deps=$($d.Count)"
    "  dsh-knowledge       bundle=$($b -contains 'dsh-knowledge')        dep=$($d -contains 'dsh-knowledge')"
    "  dsh-weaver          bundle=$($b -contains 'dsh-weaver')           dep=$($d -contains 'dsh-weaver')"
    "  dsh-knowledge-recall bundle=$($b -contains 'dsh-knowledge-recall') dep=$($d -contains 'dsh-knowledge-recall')"
    if (Test-Path $marker) { "marker: " + (Get-Content $marker -Tail 2 | Out-String).Trim() } else { "marker: (还没有)" }
  }
  'apply' {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $bak = "$pj.bak-cutover-$stamp"
    Copy-Item $pj $bak
    $j = Read-Profile
    $j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-weaver' -and $_ -ne 'dsh-knowledge-recall' })
    if (-not (@($j.dsh.profile.bundles) -contains 'dsh-knowledge')) { $j.dsh.profile.bundles = @($j.dsh.profile.bundles) + 'dsh-knowledge' }
    $deps = $j.dependencies
    $deps.PSObject.Properties.Remove('dsh-weaver'); $deps.PSObject.Properties.Remove('dsh-knowledge-recall')
    $deps | Add-Member -NotePropertyName 'dsh-knowledge' -NotePropertyValue 'link:../../vendor/dsh-knowledge' -Force
    Save-Profile $j
    "已切换；备份=$bak"
    "下一步：重启 DSH，然后 pwsh -File $PSCommandPath -Action verify"
  }
  'rollback' {
    $latest = Get-ChildItem (Split-Path $pj) -Filter 'package.json.bak-cutover-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) { throw '没有 cutover 备份可回滚' }
    Copy-Item $latest.FullName $pj -Force
    "已回滚到 $($latest.Name)"
  }
  'verify' {
    if (-not (Test-Path $marker)) { "未出现加载打点 —— 新包没被加载（或还没重启）"; break }
    $lines = Get-Content $marker
    $hit = $lines | Where-Object { $_ -match 'dsh-knowledge/weaver' } | Select-Object -Last 1
    if ($hit) { "新包已加载：$hit" } else { "打点里没有 dsh-knowledge/weaver —— 仍是老包" }
  }
}
