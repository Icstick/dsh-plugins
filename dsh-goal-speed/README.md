# dsh-goal-speed

只保留 dsh-soup 的两个功能：**多行 GoalBar** + **实时 Token 流速徽标**。

## 2026-10-25：收编 + 瘦身

- 来源：原只存在于 `~/.dsh/vendor/dsh-goal-speed`（真目录、无版本控制）。已复制进本仓并建 git；
  vendor 侧改为 junction 指回本仓；原目录另存 `archive/plugin-backups/dsh-goal-speed-20261025`。
- 瘦身：`lib/client.js` 从 **1522.7 KB → 254.3 KB**（-83%）。
  做法是新增 `lib/client.entry.slim.js`，去掉 `codemirror-modules.js` 那一支导入——
  它只服务资源管理器/文件预览的编辑器，而这两个功能在本机是关的（`SOUP_EXPLORER=false` / `SOUP_FILE_PREVIEW=false`）。

## 构建

esbuild 不在本包依赖里，用现成的：

    $exe = 'D:\DSH_workspace\plugins\dsh-reasoning-effort\node_modules\.pnpm\@esbuild+win32-x64@0.25.12\node_modules\@esbuild\win32-x64\esbuild.exe'
    & $exe lib/client.entry.slim.js --bundle --format=iife --platform=browser --target=es2020 --outfile=lib/client.js

**注意**：sl 版不带 CodeMirror。若将来要把 `SOUP_EXPLORER` / `SOUP_FILE_PREVIEW` 打开，
必须改回 `lib/client.entry.js` 重新构建，否则编辑器会因缺 `@codemirror/*` 报错。
完整产物备份：`lib/client.js.bak-full-20261025`。

## 回滚

    Copy-Item lib\client.js.bak-full-20261025 lib\client.js

或 `git revert` 瘦身那次提交。
