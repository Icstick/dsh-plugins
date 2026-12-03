# dsh-local-ports

本机观察口：**一条诊断路由 + 一条会话探测**，共用一个路由栅栏。

合并自两个包（PLAN.md 1.1「起手组」）：

| entry id（不变） | 模块子路径 | 原来是谁 |
|---|---|---|
| `dsh-diag-port` | `dsh-local-ports/diag` | dsh-diag-port（只读诊断：/dsh-diag/{status,full,ping}） |
| `dsh-resume-agent` | `dsh-local-ports/resume` | dsh-resume-agent（/dsh-resume-agent/{status,probe,resume} + 工具 `resume_agent`） |

**为什么这两个能合**：它们都是「本机低权限观察口」，都只绑回环、都只读（写路径默认关闭），
以及——各自原本带一份不等价的栅栏实现。合并的第一收益是把四份栅栏收敛成一份（`src/guard.mjs`）。

## 结构

```
cordis.patch.yml   两条 insert，entry id 沿用旧值（改名会让 UI 开关静默失效）
src/guard.mjs      四道闸：Host → 回环 → Origin 同源 → connection.requestRejection；每次都写 x-route-guard
src/diag.mjs       诊断路由（原 dsh-diag-port 逻辑，import guard）
src/resume.mjs     探测路由 + 工具（原 dsh-resume-agent 逻辑，import guard；写路径默认 403）
src/index.mjs      包根：故意抛错，防止有人用 "." 当 entry
test/ports.test.mjs 10 条自检（假 ctx / 假 res 驱动真实 handler，不需要 DSH 宿主）
```

**两条 entry 用子路径，不是同一模块插两行**：同一模块插两行 = 同一个模块 URL、同一个 plugin 实例，
改源码或热重载时一起重建（mech.md §1.5）。子路径是两个模块 URL，互不拖累；共享 `src/guard.mjs`，
所以改动栅栏时两条会一起重建——这是想要的。

## 自检

```
node --test "test/*.test.mjs"     # 10 pass
```

覆盖：无 Host / 非回环 Host / 跨源 Origin / 回环同源放行 / 宿主 401 / 宿主放行 /
resume 的 dry=1 与 dry=0 / 缺参 400 / 栅栏先于业务 / 两条 entry 的模块形状（含 default 导出）。

## 落地（在 A 机上做，B 这边只给代码）

前置：`PLAN.md` 0.5「部署组不重复插同一 entry id」**必须先验过**（本项目交接里它还是未验证项）。

1. 建 junction：`mklink /J C:\Users\Administrator\.dsh\vendor\dsh-local-ports D:\DSH_workspace\my-plugins\dsh-local-ports`，
   并在 profile 的 `package.json` dependencies 里加 `"dsh-local-ports": "link:../../vendor/dsh-local-ports"`。
2. profile `package.json` 的 `dsh.profile.bundles`：把 `dsh-diag-port`、`dsh-resume-agent` 两条**换成** `dsh-local-ports`（一次只动这一组）。
3. 重启 DSH（bundle 自己的 patch 不热更；见 mech.md §1.5）。
4. 验收：
   - `curl -sS -D- http://127.0.0.1:<port>/dsh-diag/ping` → 200，且响应头有 `x-route-guard`
   - 非回环 Host / 跨源 Origin → 403，`x-route-guard: deny-rebind|deny-origin`
   - `/dsh-resume-agent/resume?session=x&dry=1` → 200；`&dry=0` → 403（写路径默认关）
   - plugin-manager 里两条开关仍在，各自能单独关（这是 entry id 不变的判据）
5. 回滚：bundles 里把 `dsh-local-ports` 换回两条旧包名，重启即可。旧包源码不动（.bak-20261024-security 还在）。

## 已知未验证 / 留给 A 机开机后确认

1. **entry `name` 从包名变成子路径**（`dsh-diag-port` → `dsh-local-ports/diag`）。entry **id** 没变，profile 层我也 grep 过
   A 的 `cordis.patch.yml`：这两个 id 零命中，所以 profile patch 不会失配。但 plugin-manager 的 UI 开关写入时是否带 `name` 断言，
   本地源码没核到——需在 A 上打开/关闭一次这两个开关，看写入形状与日志有无 warn。
2. `PLAN.md` 0.5（同 entry id 不重复插入）仍未实测，是阶段 1 的准入条件；本包按"新包插入 + 旧包摘除"设计，不产生同 id 两行。
3. 运行时未验证：本仓库只在 B 上用假宿主自检过，没有在真 DSH 里跑过（B 的 profile 未被修改，本包未安装）。
4. 归属：原 dsh-diag-port / dsh-resume-agent 都无 git 仓库，2026-10-24 夜以 tar 快照保留
   （cloud-server:`/mnt/datadisk/git/handoff/plugin-consolidation-20261024/akari-snapshot-20261024.tar.gz`，
   sha256 `8ba70cf75d15086864245b1cd7becccecb8f7d5df95a22f339c6215e6a64b5fa`）。

## 共享密钥（2026-10-25，与 A 侧同约定）

路由默认要宿主凭证（无凭证 401）。为了让「GUI 挂掉时」还能用 curl 探，加了**可选的共享密钥闸**：

- 落点：`%DSH_HOME%\run\local-ports.key`（**不进 _shared 仓** —— 那目录是 git 仓且推 cloud）
- 判定顺序：Host → 回环 → Origin → **密钥** → 宿主 requestRejection。
  密钥**不绕过**任何一道前置闸（非回环 Host / 跨源 Origin 即便带对密钥也 403）。
- 带对密钥放行时：响应头 `x-route-guard: key`（与宿主认证放行的 `connection` 分开，一眼可辨），并记一行日志（UA + 来源端口）。
- 密钥文件不存在 = 该闸不生效，退回宿主认证（不报错、不放宽）。

### 换密钥不需要重启（2026-10-27 实测，A 机）

`readKey()` 在每次判定时读文件（5s TTL），**文件不存在时也不缓存失败态**，
所以生成、轮换、删除密钥都是热的 —— 改完等 ≤5 秒即生效，无需重启 DSH。
（A 上实测：withKey 200 `key` / withoutKey 401 `connection-deny` / wrongKey 401 / rebind+key 403 `deny-rebind`。）

### 生成 / 轮换（必须收紧 ACL）

```powershell
powershell -File scripts/make-key.ps1            # 首次
powershell -File scripts/make-key.ps1 -Force     # 轮换
```

它用 `icacls <key> /inheritance:r /grant:r <user>:F SYSTEM:F Administrators:F` 收紧——
因为 `%DSH_HOME%\run` 的默认继承里有 `CodexSandboxUsers:(RX)` 与两个带 `(W,D,DC)` 的非唯一 SID。

### 日志落在哪（GUI 进程没有 stdout）

DSH 是 GUI 进程，`console.log` 没有承接者 —— 宿主侧看不到守卫打印的任何一行。
因此两类「必须留痕」的事件改成**同时写文件**：

- 密钥放行：每次一行（ua + srcPort + url）
- gate4 归属诊断：每进程只一行（候选清单 + resolved）

落点：`%DSH_HOME%\logs\local-ports-guard.log`（环境变量 `DSH_GUARD_LOG` 可覆盖），
超过 1 MB 轮转到 `.1`。不做每请求写，只在上述两类事件时写。

### 单飞

`/dsh-diag/status` 与 `/full` 各会 spawn 一次 `dsh-doctor`（180s 超时）。同刻只允许一个在跑；
第二个返回 **409**，body 里带在跑者的 `what / pid / startedAt`。
