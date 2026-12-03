# dsh-chibi-decor

DSH Web GUI 装饰插件：全屏壁纸 + 可拖拽角色立绘，设置页完整可配。

## 功能

- **背景壁纸**：默认内置大肥鱼壁纸；设置页可填本地图片路径或 URL 自选
- **填充模式**：铺满(裁剪) / 完整显示 / 拉伸填满；图片位置九宫格
- **透明度**：浅色/深色主题各自独立档位
- **角色立绘**：默认 DSH 娘（可换图）；拖拽移动、滚轮缩放、双击还原；自动面向屏幕中央
- 设置入口：**设置 → 装饰**（顶层页签，与费用/Vision Router 同层），改动即时生效、持久化到 settings.yaml

## 架构

- Host 半侧 `lib/index.js`：settings 命名空间 `chibi-decor`；图片代理路由
  `/dsh-chibi/img?k=wall|girl`（本地路径直读、URL 服务端拉取、空=内置）；
  注入走 `webserver/index-inject` **结构化行**（`{kind:'style'}` + `{kind:'script'}`，启动配置内联）；
  0.1.x 时代的 tapIndex 在桌面版会被丢弃，已弃用
- 浏览器半侧 `client.js`：设置页「装饰」section；改动写 `settingsScope`
  并调用页面上的 `window.__dshDecorAPI.apply(cfg)` 即时生效
- 拖拽位置/滚轮高度记忆在 localStorage（`dsh-chibi-decor:pos`）

## 配置字段（settings.yaml 命名空间 chibi-decor）

| 字段 | 默认 | 说明 |
|---|---|---|
| sidebarTint | 40 | **左栏底板不透明度 %**：0=全透明（壁纸全透过去）／40=一层薄底板／100=实心 |
| contentTint | 0 | **正文区底板不透明度 %**（同上） |
| dockTint | 0 | **右栏底板不透明度 %**（同上） |
| wallEnabled | true | 启用背景图 |
| wallPath | '' | 空=内置 wall.webp；或绝对路径 / http(s) URL |
| wallMode | cover | cover 铺满裁剪 / contain 完整 / fill 拉伸 |
| wallPosition | center | 九宫格位置（object-position） |
| wallOpacityLight / wallOpacityDark | 42 / 90 | 壁纸透明度 % |
| girlEnabled | true | 启用立绘 |
| girlPath | '' | 空=内置 dsh-girl.webp |
| girlSize | 44 | 立绘高度 = 视口高度 % |
| girlOpacityLight / girlOpacityDark | 96 / 96 | 立绘透明度 % |

## 桌面版（Electron）与遮挡处理（2026-09-30 实测）

- 壁纸是 `z-index:-1` 的一层，**任何铺了不透明底色的布局列都会把它盖住**。0.2.0-rc.2 上实测挡人的是
  `DIV.BynINW_centerCol`(rgb(21,21,23)) 与 `BynINW_sidebarCol`/`_2H3hWW_root`(rgb(27,27,28))，
  **不是**容器 `_frame`（早期记录里的 `frameCol` 属误判，打包产物里没有这个类）
- 因此有两层处理：① DECOR_CSS 按**后缀**匹配 `[class*="_centerCol"|"_sidebarCol"|"_tabHost"|"_frame"]`
  （哈希前缀随构建变、后缀稳定）② 注入脚本运行时扫「占视口 ≥12% 且背景 alpha ≥0.9」的层并置透明
  —— **不认名字**，类名再改也不会重演
- 三栏底板（`sidebarTint`/`contentTint`/`dockTint`）在运行时用
  `color-mix(in srgb, var(--dsw-alias-bg-base) R%, transparent)` 上色 → 明暗主题自动跟随；
  **只作用在列根上**，列内的大层交给 ② 置透明（否则会叠成两层，40% 看起来像 64%）
- 诊断口：渲染器把候选层清单 + 三个采样点的 `elementsFromPoint` 栈 `sendBeacon` 回传
  `/dsh-chibi/diag`，服务端落盘 `%TEMP%\dsh-chibi-decor-diag.jsonl`（排桌面端渲染问题就靠它）
- **改代码要重启桌面版**（插件在启动时装载）；只改配置的话刷新一次页面即可

## 安装 / 更新 / 卸载

```powershell
dsh plugin --profile web add link:D:/DSH_workspace/plugins/dsh-chibi-decor   # 安装或更新（幂等）
# 改完代码后：重启 dsh web，浏览器 F5
dsh plugin --profile desktop add link:D:/DSH_workspace/plugins/dsh-chibi-decor  # 桌面版同样一份
dsh plugin --profile web remove dsh-chibi-decor                             # 卸载
```

## 素材来源

- `assets/wall.webp`：llm-girls 收藏 `09-日常整活/069-加班到九点，刚吃上饭`
- `assets/dsh-girl.webp`：llm-girls `角色基准图/02-DeepSeek Harness 娘/035` 抠图（白底 flood-fill）
