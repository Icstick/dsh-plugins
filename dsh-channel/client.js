// dsh-fleet —— 浏览器半侧：启动卡（splash）+ 未读提醒（右下角小药丸）
//
// 数据来自宿主进程内的 127.0.0.1:8799：{ boot, state }
//   boot  = ~/.dsh/dsh-boot.json（启动探测六项，每完成一项立刻落盘）
//   state = ~/.dsh/fleet-state.json（心跳每 2 分钟刷的本机未读数）
// 启动卡只在 boot 还没跑完时出现；未读提醒是常驻的，有就亮，没有就不占地方。
window.__ModuleLoader__.load({
  id: 'dsh-fleet',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    exports.name = 'dsh-fleet'

    var ENDPOINT = 'http://127.0.0.1:8799/'

    var CSS = [
      '#dfx-splash{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;',
      'background:radial-gradient(120% 90% at 50% 0%,#1b1b22 0%,#0e0e12 55%,#08080b 100%);',
      'font:13px/1.6 ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif;color:#c9c9d4;transition:opacity .45s ease}',
      '#dfx-splash[data-out="1"]{opacity:0;pointer-events:none}',
      '#dfx-card{width:430px;padding:24px 26px 18px;border-radius:14px;background:rgba(22,22,28,.88);',
      'border:1px solid rgba(255,255,255,.07);box-shadow:0 24px 64px rgba(0,0,0,.6)}',
      '#dfx-title{font-size:15px;letter-spacing:.12em;color:#9d7f8f;margin:0 0 3px}',
      '#dfx-sub{font-size:11px;color:#5c5c68;letter-spacing:.06em;margin:0 0 16px}',
      '#dfx-grid{display:grid;grid-template-columns:1fr 1fr;gap:9px}',
      '.dfx-cell{display:flex;align-items:center;gap:9px;padding:10px 12px;border-radius:9px;',
      'background:rgba(255,255,255,.028);border:1px solid rgba(255,255,255,.05);transition:background .25s,border-color .25s}',
      '.dfx-cell[data-s="ok"]{background:rgba(84,170,100,.10);border-color:rgba(84,170,100,.28)}',
      '.dfx-cell[data-s="warn"]{background:rgba(214,160,64,.10);border-color:rgba(214,160,64,.30)}',
      '.dfx-cell[data-s="fail"]{background:rgba(200,80,92,.12);border-color:rgba(200,80,92,.34)}',
      '.dfx-dot{width:9px;height:9px;border-radius:50%;flex:0 0 auto;background:#4a4a55;transition:background .25s,box-shadow .25s}',
      '.dfx-cell[data-s="run"] .dfx-dot{background:#c99a4e;animation:dfx-pulse 1.05s ease-in-out infinite}',
      '.dfx-cell[data-s="ok"] .dfx-dot{background:#5cba72;box-shadow:0 0 9px rgba(92,186,114,.65)}',
      '.dfx-cell[data-s="warn"] .dfx-dot{background:#d9a44e;box-shadow:0 0 9px rgba(217,164,78,.6)}',
      '.dfx-cell[data-s="fail"] .dfx-dot{background:#d2505e;box-shadow:0 0 10px rgba(210,80,94,.7)}',
      '.dfx-cell[data-s="skip"] .dfx-dot{background:transparent;border:1px solid #55555f}',
      '@keyframes dfx-pulse{0%,100%{opacity:.35}50%{opacity:1}}',
      '.dfx-name{font-size:12.5px;color:#dcdce6}',
      '.dfx-detail{font-size:10.5px;color:#6d6d78;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:132px}',
      '#dfx-foot{margin-top:14px;display:flex;justify-content:space-between;font-size:10.5px;color:#4a4a55;letter-spacing:.05em}',
      '#dfx-pill{position:fixed;right:18px;bottom:16px;z-index:2147482000;display:none;align-items:center;gap:7px;',
      'padding:7px 13px;border-radius:999px;background:rgba(28,24,32,.92);border:1px solid rgba(217,164,78,.45);',
      'color:#e3c88f;font:12px/1 ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.45);cursor:default}',
      '#dfx-pill[data-on="1"]{display:flex}',
      '#dfx-pill .b{width:6px;height:6px;border-radius:50%;background:#d9a44e;box-shadow:0 0 8px rgba(217,164,78,.8)}',
    ].join('')

    function el(tag, id, cls) { var n = document.createElement(tag); if (id) n.id = id; if (cls) n.className = cls; return n }

    function style() {
      if (document.getElementById('dfx-style')) return
      var s = el('style', 'dfx-style'); s.textContent = CSS; document.head.appendChild(s)
    }

    function mountSplash() {
      var old = document.getElementById('dfx-splash'); if (old) return old
      var root = el('div', 'dfx-splash'), card = el('div', 'dfx-card')
      var h = el('div', 'dfx-title'); h.textContent = '御影家机队'
      var sub = el('div', 'dfx-sub'); sub.textContent = '启动对齐'
      var grid = el('div', 'dfx-grid'); grid.id = 'dfx-grid'
      var foot = el('div', 'dfx-foot')
      var l = el('span'); l.textContent = 'FLEET · BOOT'
      var r = el('span'); r.id = 'dfx-elapsed'
      foot.appendChild(l); foot.appendChild(r)
      card.appendChild(h); card.appendChild(sub); card.appendChild(grid); card.appendChild(foot)
      root.appendChild(card); document.body.appendChild(root)
      return root
    }

    function renderSplash(root, boot) {
      var grid = root.querySelector('#dfx-grid')
      var steps = (boot && boot.steps) || []
      if (grid.children.length !== steps.length) {
        grid.textContent = ''
        steps.forEach(function () {
          var cell = el('div', null, 'dfx-cell'); cell.setAttribute('data-s', 'run')
          var dot = el('span', null, 'dfx-dot'); var box = el('div')
          box.appendChild(el('div', null, 'dfx-name')); box.appendChild(el('div', null, 'dfx-detail'))
          cell.appendChild(dot); cell.appendChild(box); grid.appendChild(cell)
        })
      }
      steps.forEach(function (s, i) {
        var cell = grid.children[i]; if (!cell) return
        cell.setAttribute('data-s', s.state || 'run')
        cell.querySelector('.dfx-name').textContent = s.name
        cell.querySelector('.dfx-detail').textContent = s.detail || (s.state === 'run' ? '进行中…' : '')
      })
      var e2 = root.querySelector('#dfx-elapsed')
      var done = steps.filter(function (s) { return s.state && s.state !== 'run' }).length
      if (e2) e2.textContent = done + '/' + steps.length
    }

    function hideSplash(root, delay) {
      setTimeout(function () {
        root.setAttribute('data-out', '1')
        setTimeout(function () { try { root.remove() } catch (e) {} }, 500)
      }, delay)
    }

    function renderPill(st) {
      var pill = document.getElementById('dfx-pill')
      if (!pill) {
        pill = el('div', 'dfx-pill')
        pill.appendChild(el('span', null, 'b'))
        var t = el('span'); t.className = 't'; pill.appendChild(t)
        document.body.appendChild(pill)
      }
      var n = (st && st.unread) || 0
      pill.setAttribute('data-on', n > 0 ? '1' : '0')
      var label = pill.querySelector('.t')
      if (label) label.textContent = n > 0 ? (n + ' 封未读 · ' + (st.role || '')) : ''
    }

    exports.apply = function () {
      if (typeof document === 'undefined') return
      style()
      var splash = null
      var bootShown = false
      var misses = 0
      function poll() {
        fetch(ENDPOINT, { cache: 'no-store' })
          .then(function (r) { return r.json() })
          .then(function (j) {
            misses = 0
            var boot = j && j.boot
            if (boot && !boot.done && !bootShown) {
              bootShown = true
              splash = mountSplash()
            }
            if (splash) renderSplash(splash, boot)
            var allDone = boot && (boot.steps || []).every(function (s) { return s.state && s.state !== 'run' })
            if (splash && allDone) {
              var bad = (boot.steps || []).some(function (s) { return s.state === 'fail' })
              hideSplash(splash, bad ? 8000 : 1200)
              splash = null
            }
            renderPill(j && j.state)
          })
          .catch(function () {
            misses++
            if (misses === 10 && splash) { hideSplash(splash, 0); splash = null }
          })
      }
      poll()
      // 前 20 秒密一点（启动卡），之后每 20 秒看一次（只为未读提醒）
      var fast = setInterval(poll, 350)
      setTimeout(function () { clearInterval(fast); setInterval(poll, 20000) }, 20000)
    }

    return module.exports
  },
})
