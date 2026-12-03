// dsh-session-pulse —— 浏览器半侧（client bundle）
// 会话条状态视觉 + 待决断系统通知。
//
//   运行中            → 整条背景一道光扫过
//   有待决断          → 橙黄呼吸灯 + 左边橙条
//   已完成未读        → 淡绿静底 + 左边绿条
//   会话最后一轮失败   → 淡红呼吸灯 + 左边红条
//   出现待决断         → 系统通知（只在窗口不在前台时发）
//
// 两路状态源：
//   ctx.uiSession.sessionStatus —— Map<SessionId,{running,pendingInteraction,completionUnread}>（前两态）
//   remote event api-session/error —— 第四态（sessionStatus 里没有这个字段）
window.__ModuleLoader__.load({
  id: 'dsh-session-pulse',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    exports.name = 'dsh-session-pulse'
    exports.inject = ['uiSession']

    var CSS = [
      '/* 运行中：箭头跑马灯扫过整条背景 */',
      '@keyframes dsp-sweep { from { background-position: 190% 50%; } to { background-position: -90% 50%; } }',
      '[data-row-key^="session:"]:has(svg[data-state="ongoing"]) {',
      '  background-image: linear-gradient(100deg, rgba(90,160,255,0) 28%, rgba(130,190,255,.25) 45%, rgba(205,235,255,.62) 50%, rgba(130,190,255,.25) 55%, rgba(90,160,255,0) 72%);',
      '  background-size: 220% 100%;',
      '  background-repeat: no-repeat;',
      '  animation: dsp-sweep 1.6s linear infinite;',
      '}',
      '',
      '/* 待决断：橙黄呼吸灯 + 左边橙条 */',
      '@keyframes dsp-breath-warn { 0%,100% { background-color: rgba(255,178,64,.08); } 50% { background-color: rgba(255,178,64,.34); } }',
      '[data-row-key^="session:"]:has(span[data-state="warning"]) {',
      '  background-image: linear-gradient(90deg, rgba(255,178,64,.8) 0 6px, transparent 6px);',
      '  animation: dsp-breath-warn 2.8s ease-in-out infinite;',
      '}',
      '',
      '/* 完成未读：淡绿静底 + 左边绿条 */',
      '[data-row-key^="session:"]:has(span[data-state="done"]) {',
      '  background-color: rgba(72,196,124,.20);',
      '  background-image: linear-gradient(90deg, rgba(72,196,124,.75) 0 6px, transparent 6px);',
      '}',
      '',
      '/* 故障：淡红呼吸灯 + 左边红条。',
      '   !important 是故意的 —— 本规则特异性 (0,2,0) 低于 done 的 :has() (0,2,1)，',
      '   不压就会被「失败行同时也算完成未读」的绿底盖过去。 */',
      '@keyframes dsp-breath-err { 0%,100% { background-color: rgba(240,90,90,.10); } 50% { background-color: rgba(240,90,90,.34); } }',
      '[data-row-key^="session:"][data-dsp-error="1"] {',
      '  background-image: linear-gradient(90deg, rgba(240,90,90,.8) 0 6px, transparent 6px) !important;',
      '  animation: dsp-breath-err 2.8s ease-in-out infinite !important;',
      '}',
      '',
      '@media (prefers-reduced-motion: reduce) {',
      '  [data-row-key^="session:"] { animation: none !important; }',
      '  /* 关掉动画也要能看出状态，给静态底色兜底 */',
      '  [data-row-key^="session:"]:has(span[data-state="warning"]) { background-color: rgba(255,178,64,.22) !important; }',
      '  [data-row-key^="session:"][data-dsp-error="1"] { background-color: rgba(240,90,90,.22) !important; }',
      '}',
    ].join('\n')

    var KIND_LABEL = {
      approval: '要你批准一个工具调用',
      question: '有一个问题等你回答',
      'plan-review': '有一份计划等你过目',
    }

    exports.apply = function (ctx) {
      var style = document.createElement('style')
      style.setAttribute('data-plugin', 'dsh-session-pulse')
      style.textContent = CSS
      ;(document.head || document.documentElement).appendChild(style)

      var cleanups = []

      // ── 第四态：会话最后一轮失败 ──────────────────────────────
      // 信号源 = forwarded remote event `api-session/error`
      //   （packages/api/remotes/src/remote-events.ts:25）
      //   签名 (sessionId, message) —— session-controller/src/types.ts:618
      //   注意它也可能来自会话激活/resume 失败的路径，不全是跑轮失败（未细分）
      // 清除口径跟随 harness 自己：下一轮开始（running=true）复位
      //   （api/session-controller/src/client/sessions/session.ts:260-261）
      var errored = Object.create(null)
      var markQueued = false

      function markRows() {
        var rows = document.querySelectorAll('[data-row-key^="session:"]')
        for (var i = 0; i < rows.length; i++) {
          var el = rows[i]
          var key = String(el.getAttribute('data-row-key') || '')
          if (key.slice(0, 8) !== 'session:') continue
          if (errored[key.slice(8)]) el.setAttribute('data-dsp-error', '1')
          else el.removeAttribute('data-dsp-error')
        }
      }

      function queueMark() {
        if (Object.keys(errored).length === 0) return
        if (markQueued) return
        markQueued = true
        var run = function () { markQueued = false; markRows() }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
        else setTimeout(run, 16)
      }

      var remote = null
      try { remote = ctx.get('remote') } catch (e) {}
      if (remote && typeof remote.$on === 'function') {
        try {
          remote.$on('api-session/error', function (sessionId) {
            if (sessionId === undefined || sessionId === null) return
            errored[String(sessionId)] = true
            queueMark()
          })
          remote.$on('api-session/status', function (sessionId, running) {
            if (running !== true) return
            var k = String(sessionId)
            if (errored[k]) { delete errored[k]; queueMark() }
          })
          remote.$on('api-session/removed', function (sessionId) {
            delete errored[String(sessionId)]
          })
        } catch (e) {}
      }

      // 行元素会随 React 重渲染重建，标记不能假设设一次就一直在
      if (typeof MutationObserver !== 'undefined') {
        try {
          var mo = new MutationObserver(function () { queueMark() })
          mo.observe(document.body || document.documentElement, { childList: true, subtree: true })
          cleanups.push(function () { mo.disconnect() })
        } catch (e) {}
      }

      // ── 前两态 + 通知 ─────────────────────────────────────
      var svc = null
      try { svc = ctx.get('uiSession') } catch (e) {}
      var status = svc && svc.sessionStatus
      if (!status) { if (cleanups.length && typeof ctx.effect === 'function') ctx.effect(function () { return function () { for (var i = 0; i < cleanups.length; i++) try { cleanups[i]() } catch (e) {} } }); return }

      function post(label, sessionId) {
        try {
          var n = new Notification('有一件等你决断的事', {
            body: label,
            tag: 'dsp-' + String(sessionId),
            requireInteraction: true,
          })
          n.onclick = function () {
            try { window.focus() } catch (e) {}
            try { n.close() } catch (e) {}
          }
        } catch (e) {}
      }

      function fire(sessionId, p) {
        if (typeof Notification === 'undefined') return
        try {
          if (document.hasFocus() && document.visibilityState === 'visible') return
        } catch (e) {}
        var label = KIND_LABEL[String((p && p.kind) || '?')] || '有一件事等你处理'
        if (Notification.permission === 'granted') { post(label, sessionId); return }
        if (Notification.permission === 'denied') return
        try {
          Notification.requestPermission().then(function (r) {
            if (r === 'granted') post(label, sessionId)
          })
        } catch (e) {}
      }

      var seen = Object.create(null)
      function scan() {
        var snap
        try { snap = status.getSnapshot() } catch (e) { return }
        if (!snap || typeof snap.forEach !== 'function') return
        snap.forEach(function (st, id) {
          var p = st && st.pendingInteraction
          if (p) {
            var sig = String(p.kind) + ':' + String(p.key)
            if (seen[id] !== sig) { seen[id] = sig; fire(id, p) }
          } else if (seen[id]) { delete seen[id] }
        })
      }

      var unsub = null
      try { unsub = status.subscribe(scan) } catch (e) {}
      scan()

      if (typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () {
            try { if (typeof unsub === 'function') unsub() } catch (e) {}
            try { style.remove() } catch (e) {}
            for (var i = 0; i < cleanups.length; i++) { try { cleanups[i]() } catch (e) {} }
          }
        })
      }
    }

    return module.exports
  },
})
