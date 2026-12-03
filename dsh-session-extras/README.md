# dsh-session-extras

会话界面域的**部署组**（阶段 1.3 第一步：只换部署单元，不搬代码）。

## 它包含什么

| entry id | 来自 | 作用 |
|---|---|---|
| session-pulse | dsh-session-pulse | 会话条状态视觉（运行扫光 / 待决断呼吸 / 完成淡绿 / 失败淡红）+ 待决断系统通知 |
| session-tab | dsh-session-tab | 右栏打开第二个会话，与中屏并排 |
| persona-spinner-mio | dsh-persona-spinner-mio | 把「深度求索中…」换成御影澪的口语 |
| ui-goal-speed | dsh-goal-speed | 多行 GoalBar + 会话头部实时 token 流速徽标 |

## 为什么这样合

四个都是**纯浏览器侧**、零路由（spinner 有一条只读探针）、低权限的「会话这一屏」增强件。
按「共用一个包的灵魂」判据：同一 UI 面、同一生命周期、同一失效语义（界面增强挂了就一起没，可接受）。

## 现在到哪一步

- ✅ 部署组：四条 entry 收进一个 bundle，profile 里只登记本包一项
- ⬜ 合体：把四个成员源码搬进本仓（需先处理：goal-speed 的 1.5 MB soup 产物要瘦身、persona-spinner 是模板生成的产物）

## 铁律

entry id 一个不改；包名可以换但 storage 域要沿用；disabled 状态逐条迁移核对。
