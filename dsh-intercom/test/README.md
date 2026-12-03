# dsh-intercom 多对端（peers）测试

多对端（peers）改造的**验收基线** —— 2026-10-10 · tester。
写法是「先于实现」：t1 先交付了一版**红的**，把「改完必须满足什么」写成可判定的形式；t2 落地后转全绿。
依据：`reports/multimachine-20261010/intercom-multipeer-assessment-20261010.md`。

## 跑

```bash
cd D:/DSH_workspace/plugins/dsh-intercom

node --test test/multipeer.test.mjs   # 验收基线（35 条）
node test/mutation-check.mjs          # 元测试：这些断言还咬得住吗（10 个变异体）
```

从别处跑也行（路径相对测试文件解析，与 cwd 无关）。

⚠ **一定要显式给路径。** Node 的测试发现会把 **`test/` 目录下的所有 `.mjs`** 都当测试文件 ——
**文件名避开 `*.test.mjs` 并不够**：裸 `node --test` 会把 `mutation-check.mjs`（连同 `test/stubs/*.mjs`）
一起扫进来执行。实测后果：元测试被当测试跑，而测试运行器给子进程注入的 `NODE_TEST_CONTEXT`
会让它的孙进程以为自己在跑测试子进程、一个 TAP 字都不吐（exit 0 + 空输出），整轮变红。
现在 `mutation-check.mjs` 检测到这种加载会**跳过并在 stderr 说明**，不再把门禁弄红；
但仍然建议显式给路径。（`plugins/dsh-stdf` 的 package.json 也是显式列文件的写法，同一个原因。）

不装任何依赖。真实的 `@deepseek-ai/dsh-tools` / `@deepseek-ai/schemastery` 由宿主提供，
裸仓库里解析不到 —— 走 `test/stubs/`（沿用 `plugins/dsh-stdf/test` 的同一约定），
用 `node:module` 的同步 resolve 钩子把那两个裸名指向替身。

## 现在是什么状态

| 对谁跑 | 结果 |
|---|---|
| **当前 `index.mjs`** | **35 条：35 过 / 0 红 / 0 待办**，exit 0（2026-10-10 尾反斜杠规则改窄 + watch 的 peer 校验） |
| 改造前的 `index.mjs`（t1 交付当时） | 3 过 / 21 红（当时 24 条），exit 1 |
| 一份一次性的参考实现（t1 交付当时） | 24 全绿，exit 0 |

中间那行是 t1 交付时的**双向验证**：先证明这套测试**能被满足**，再证明它对未改的代码**确实红**。
参考实现放在系统临时目录里跑，跑完即删，从未落进仓库、也没碰过 `index.mjs`。

## 断言真的咬得住吗 —— `node test/mutation-check.mjs`

全绿的测试如果咬不住，等于没有。`mutation-check.mjs` 把实现里 10 处逐个改坏（"变异体"），
每改一处跑一遍全套，断言「红的集合」与**声明的期望集合恰好相等**。

当前：**10 个变异体，9 个被对应的断言咬住，1 个已知无保护**（exit 0）。

它自己也有三条硬规则，缺一条它就会变成「判据看起来在工作」：

1. **基线必须先绿** —— 实现本来就坏着时，N 个变异体「全红」会被读成「断言全咬住了」，那是虚假的信心；
2. **恰好相等** —— 多咬一条、少咬一条都算失败（「有测试响了」≠「对的那颗牙咬了」）；
3. **对不上源码就大声失败** —— 变异体按源码文本打下，匹配次数 ≠ 1 就报错退出，**绝不静默跳过**；
   期望里的测试名如果在基线里不存在，同样报错。`index.mjs` 一改，这里会第一个告诉你。

### 喂给它结果的是 TAP，不是默认那份给人看的输出

三条都是实测踩出来的（Node v24.15.0）：

- `--test-reporter=json` **不是** Node 内置 reporter —— 会被当成包名 import：`ERR_MODULE_NOT_FOUND`，**exit=7 且 stdout 全空**。
  （内置的只有 spec / tap / dot / junit / lcov。）这种「非零退出 + 零输出」在自动化里极易被读成「测试全挂了」。
- 默认的 spec reporter **把每个失败打两遍**（inline `✖` + 末尾 "failing tests" 小节），
  拿它做「集合相等」会因为重复计数而假失败；更糟的是有人为了让它绿去加去重，把比对逻辑改松。
- TAP **会转义测试名**：反斜杠 → 两个反斜杠，`#` → 反斜杠 + `#`。
  `mutation-check.mjs` 里有 `unescapeTapName()` 还原，所以 `expect` 里写的是**人读的名字**。

## 覆盖了什么

| 条目 | 测试 |
|---|---|
| 1a `peers` 缺省/为空 → 标量视图；显式点名则报错 | `[resolvePeer a]` ×3 |
| 1b `peers` + 给了 id → 找到；找不到报错并列已知 id | `[resolvePeer b]` ×2 |
| 1c `peers` + 没给 id → `defaultPeer`，否则数组第一项；`defaultPeer` 不在 `peers` 里则报错 | `[resolvePeer c]` ×3 |
| 2 老配置逐字兼容 | `[兼容]` ×6（sh、sh 无 dshHome、`peers: []`、cmd 两端口、`tailCommand`、Config 形态） |
| 3 `shell: 'powershell'` 形态 | `[shell] powershell`、`[shell] powershell + 非空 dshHome` |
| 4 cmd / sh 原形态不变 | `[shell] cmd`、`[shell] sh` |
| 5 per-peer 字段真的 per-peer 用 | `[per-peer]` ×3（含交叉污染检查） |
| 6 `quoteFor` 的 powershell 支 | `[quoteFor]` ×6：字面量、最小例、换行不折行、拒双引号、拒反斜杠、cmd 支仍拒双引号 |
| 7 窗口盯的是哪个对端的信箱 | `[工具层] 窗口盯的是「那个对端自己的信箱」…` |
| 8 工具层契约 | `[工具层]` ×4：四个名字不变且不新增、`peer` 是可选参数、错名报错、status 显示窗口所在对端 |

**判据是字面量，不是「不报错」**：

- `[兼容]` 那 6 条比的是**黄金字符串** —— 从**改之前**的 `index.mjs` 实测抓下来的、今天真正在跑的
  命令行，写在测试文件顶部的 `GOLDEN` 里。
- `[quoteFor]` 的期望值是**手写**的（整串单引号包裹、内部单引号双写、其余一个不动），**不是**拿实现里那个
  `replace` 现算的 —— 现算就成了同义反复。
- 「拒」的两条还验了**错误信息里的关键片段**（`双引号` / `反斜杠` / `PowerShell` / `静默|吃掉`）：
  这两条「拒」是有意的取舍（宁可报错也不静默改字）。光验「抛错了」的话，
  以后有人把它改成「尽量转义」，测试不会响。

## 还没覆盖 / 待办

### 已修：`intercom_watch` 的 status/disarm 忽略 peer（2026-10-10，原 P2 一致性缺陷）

**当时的事实**（实测）：同一个 `peer` 参数，两条路两种语义 ——

| 调用 | 当时 | 现在 |
|---|---|---|
| `intercom_watch {action:'arm',    peer:'ghost-host'}` | **抛错**，列出已知 id | 抛错（不变） |
| `intercom_watch {action:'status', peer:'ghost-host'}` | 不抛，照常返回 | **抛错**，列出已知 id |
| `intercom_watch {action:'disarm', peer:'ghost-host'}` | 不抛，照常返回 | **抛错**，列出已知 id |

而 description 写着 *which peer to talk to* —— arm 报错、status 不报，这两个行为不可能都对。
（reviewer 当时判它是**一致性缺陷、P2、可挂后续**，不是功能缺陷：status/disarm 作用于已开那个窗口，
窗口自带对端，语义上讲得通；但点错的名单会被静默吞掉，「错名不静默回落」这条性质在这两路上有个缺口。）

**修法**（`index.mjs` 的 `intercom_watch`：两行 + 一个卫兵）—— **只在「显式给了 peer」或 arm 时才解析**：
status/disarm 本身用不到 peer，不该因为配置里 `defaultPeer` 写错就查不了窗口状态；
但调用方点错的名单不能被静默忽略。测试里那条不带 peer 的 disarm 先跑通，正是为了把这个卫兵的含义钉住。

它原来以 `test.todo` 落（**不污染全绿门禁**：`test.todo` 的 body 会真的跑，失败显示 ⚠ … # TODO，
但 exit code 与 fail 计数都不动 —— Node v24.15.0 实测）。**2026-10-10 修好后已转正成普通 `test`**，
并在 `mutation-check` 里补了 **M7** 钉住它（把卫兵改回「只在 arm 时解析」→ 该条断言变红）。

### 已知无保护（`mutation-check.mjs` 里显式列着，不许安静混过去）

- **MU-A**：`resolvePeer` 里「`peers` 有一项缺 id 或 peer`」那个守卫。
  去掉它，35 条**全绿** —— 没有任何断言盯着。名字写错一个字段，会静默拼出一条 ssh 到空主机名的命令。
  这是配置校验守卫，不是功能路径，所以先显式列出来、不急着补。

### 其余留白

1. **powershell 下的空正文没定义**：`psQuote('')` 给 `''`（照发一个空串），`quoteFor('sh','')` 也是 `''`，
   只有 `quoteFor('cmd','')` 抛「要发的文本是空的」。**是 cmd 特例，不是 powershell 与 cmd 不一致**。
   没人定过这个契约，所以没写成断言。
2. **真机上端到端**（ssh 到真对端跑 list / send / read）—— 不在自动化里。边界：测试不许动别的机器。
   评估 §7 那五条要在真机上人工跑。
3. **`sshRun` 实际收到的 argv** —— `spawn('ssh', …)` 没有可注入的缝（Windows 下不能靠 PATH 放 `.cmd` 替身），
   所以「工具层真的把解析出来的对端传到 ssh」只覆盖到「`resolvePeer` 被调用」，没覆盖到最终命令行。
   缓解：命令拼装是纯函数，已被 `[shell]` / `[per-peer]` / `[quoteFor]` 三组直接测到。
4. **watch 叫醒的投递落点**（`notify` 往哪投、叫醒一次即关窗）—— 需要真对端。
   （窗口落在哪个对端上，第 7 组已经测了。）
5. **`parseTail` / `budgetFlags` / `stripNoise`** —— 本次不改，有意不测。

## 夹具与边界

- `LEGACY_SH` 逐字抄自本目录的 `cordis.patch.yml`（W 机侧、对端 cloud-server、走 sh）——就是「今天那份老配置」。
- `LEGACY_CMD` 是 cmd 形态的标量配置（两个端口），覆盖 sh 之外的老形态。
- `MULTI` 里**所有主机名都用 `.invalid` 保留域**（RFC 2606，保证不解析）。
  这样即使某条用例走到了 ssh，也是当场 DNS 失败 —— **不会有任何测试路径真的连到别的机器上。**
- ⚠ 断言里出现的 `C:/Users/Meia/.dsh` 是**示例值**，不是任何一台机器的实际路径
  （A 机上的用户是 Administrator）。那里验的是转义形态与两段顺序，不是「这个路径能用」—— 别照抄。

## TESTABILITY_REQUEST —— 已满足（留作记录）

t1 当时提的要求，t2 逐条做到了，实现没有反过来改测试：

1. `export function resolvePeer(cfg, idOrUndefined)` —— 已命名导出。
2. 视图字段名 `{ id, peer, shell, attachPath, dshHome, ports, session, remoteSessionsRoot }`，`peer` = ssh 主机名。
3. `defaultPeer` 这个名字。
4. `Config.peers` 的缺省是空数组 —— 老配置不会静默改道。
5. 错名报错**同时**出现坏 id 与全部已知 id。
6. powershell 形态逐字：`$env:DSH_ATTACH_BASE='http://127.0.0.1:<port>'; node <attachPath> <sub>`（单引号、分号后一个空格）。
7. `intercom_watch` 的 status 出现窗口所在对端的 id。
