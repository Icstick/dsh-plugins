# dsh-common-ground

共识注入：把一批「大家都默认共享、无需每次重说的前提」注册成 system-prompt section。

## 从哪来

2026-10-25 从 `dsh-persona-spinner-mio` 里拆出来。那个包的本意是改运行状态文案（浏览器侧字符串），
但它的 apply 里还顺手注册了「姊妹互知」这段 system-prompt（宿主侧上下文）——两件作用面不同、
没有数据流关系的事绑在一个包里。代价是：文案那半从 DSH 0.2.0 起就坏了，而姊妹互知一直好使，
任何「这个包要不要动」的判断都得先分辨是哪一半坏。

## 结构

不是「姊妹专用包」，是一张清单：

```js
export const SOURCES = [
  { name: 'sisters', order: 120, build: sistersSection },
  // 将来：{ name: 'project-terms', order: 130, build: ... }
  //       { name: 'user-prefs',   order: 140, build: ... }
]
```

每项注册一个 section（名字 `common-ground:<source>`），各自 order、各自可关。
加一项共识只加一行，不必再拆包。

## 自检

apply 会把注册结果写到 `%USERPROFILE%\.dsh\common-ground-state.json`：

```json
{ "registered": [{ "source": "sisters", "section": "common-ground:sisters", "order": 120, "chars": 542 }], "errors": [] }
```

## 注意

拆出时**旧的还在 spinner 里**（`persona-spinner:mio:sisters`），两者内容相同，会重复注入 542 字符。
新包验证通过后再删 spinner 里那一段。
