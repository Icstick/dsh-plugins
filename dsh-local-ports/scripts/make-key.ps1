# make-key.ps1 —— 生成/轮换 local-ports 的共享密钥，并收紧 ACL。
#
# 为什么需要显式 ACL：%DSH_HOME%\run 的默认继承不干净（A 实测：CodexSandboxUsers 有 RX，
# 两个非唯一 SID 带 (W,D,DC)）。新文件会继承这些 —— 不收紧，等于密钥对本机多个主体可读可改。
#
# 用法：
#   powershell -File make-key.ps1            # 首次生成（已存在则不动）
#   powershell -File make-key.ps1 -Force     # 轮换
param(
  [string]$DshHome = $env:DSH_HOME,
  [switch]$Force
)
if (-not $DshHome) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
$dir = Join-Path $DshHome 'run'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$key = Join-Path $dir 'local-ports.key'

if ((Test-Path $key) -and -not $Force) {
  Write-Output ('已存在，未改动：' + $key + '（要轮换加 -Force）')
  exit 0
}

$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$val = [Convert]::ToBase64String($bytes)
[System.IO.File]::WriteAllText($key, $val + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))

# 用 WindowsIdentity 取 DOMAIN\User，避免把变量放进带冒号的字符串里被解析坏
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
# 授权顺序（2026-10-25 调，澪指出）：先加显式 ACE，再移除继承 —— 反过来会有一段「无任何 ACE」的窗口，
# 那时脚本自己都写不回去。现在全程至少有一条显式授权。
$grants = @(($me + ':F'), 'SYSTEM:F', 'Administrators:F')
foreach ($g in $grants) {
  & icacls $key /grant:r $g | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error ('icacls /grant:r ' + $g + ' 失败，退出码 ' + $LASTEXITCODE); exit 2 }
}
& icacls $key /inheritance:r | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Error ('icacls /inheritance:r 失败，退出码 ' + $LASTEXITCODE); exit 2 }
Write-Output ('已写 ' + $key + '（' + $val.Length + ' 字符，无 BOM）')
Write-Output ('ACL：继承已移除，授权 = ' + ($grants -join ' / '))
