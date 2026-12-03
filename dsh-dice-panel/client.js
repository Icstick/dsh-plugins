// dsh-dice-panel —— 浏览器半侧（client bundle）
// 右侧栏的「骰盘」：填目标值 -> 掷（crypto 真随机）-> 结果落面板，并回填输入框。
//
// 2026-09-29 第二轮视觉：去掉角标、字号放大、加掷骰动画。
// 动画纪律：真值在按下那一刻就算定，跳动只是表演 —— 不能边跳边算，
// 否则「动画决定结果」，那是假骰子。
window.__ModuleLoader__.load({
  id: 'dsh-dice-panel',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')

    exports.name = 'dsh-dice-panel'
    exports.inject = ['slots', 'sidebarRightTabs']

    var TYPE_ID = 'dsh-dice-panel'
    var KIND = 'dice'

    // ── 骰子引擎 ──

    function rnd(n) {
      var a = new Uint32Array(1)
      var limit = Math.floor(4294967296 / n) * n
      var x
      do { crypto.getRandomValues(a); x = a[0] } while (x >= limit)
      return (x % n) + 1
    }
    function d100() { return rnd(100) }

    /**
     * 泰拉版判定（2026-09-29 定）：≤10 暴击、≥91 大失败，跟目标值无关；
     * 中间照 COC 分档。多强的人都有约 10% 翻车率。
     */
    function levelOf(roll, target) {
      if (roll <= 10) return ['暴击', 'crit']
      if (roll >= 91) return ['大失败', 'critfail']
      if (roll <= Math.floor(target / 5)) return ['极难成功', 'extreme']
      if (roll <= Math.floor(target / 2)) return ['困难成功', 'hard']
      if (roll <= target) return ['普通成功', 'ok']
      return ['失败', 'fail']
    }

    function cocRoll(bonus, pen) {
      var units = rnd(10) - 1
      var n = 1 + Math.max(0, bonus || 0) + Math.max(0, pen || 0)
      var tens = []
      for (var i = 0; i < n; i++) tens.push(rnd(10) - 1)
      var t = (bonus > pen) ? Math.min.apply(null, tens)
        : (pen > bonus) ? Math.max.apply(null, tens)
        : tens[0]
      var v = t * 10 + units
      return v === 0 ? 100 : v
    }

    // ── 暗骰分档（2026-09-28 定）──
    //   明骰 open ：面板出完整结果；输入框填完整结果。
    //   暗骰 blind：面板只留一句「KP 掷了一次」；输入框只填一行「（KP 暗骰）」。
    // 真值照常算、照常进 hist（带 blind 标记），只是不往面板上写 —— 手感全靠这一步。

    var BLIND_SAY = '（KP 暗骰）'
    var BLIND_CARD = 'KP 掷了一次'

    /** 一次掷骰的全部结果。纯函数：不碰 state、不碰 timer。 */
    function resolveRoll(opts) {
      var o = opts || {}
      var mode = o.mode === 'blind' ? 'blind' : 'open'
      var label = o.label || ''
      var target = parseInt(o.target, 10)
      var v = cocRoll(o.bonus, o.pen)
      var lv = levelOf(v, target)
      var tag = (o.bonus > o.pen) ? '奖励骰' : (o.pen > o.bonus) ? '惩罚骰' : ''
      return {
        v: v, lv: lv[0], tone: lv[1], tag: tag, label: label, target: target,
        blind: mode === 'blind', mode: mode,
        line: (label ? label + ' ' : '') + '1D100 = ' + v + (tag ? '（' + tag + '）' : '') +
          '　目标 ' + target + ' → ' + lv[0],
      }
    }

    /** 输入框那一行：明骰给完整结果，暗骰只给一句「（KP 暗骰）」。 */
    function draftOf(res) {
      if (!res) return ''
      return res.blind ? BLIND_SAY : res.line + '　［骰盘］'
    }

    // ── 落盘：面板 → 宿主（lib/index.js 的 POST /dsh-dice-panel/roll）──
    // 浏览器写不了文件；这条通道把**完整结果**交给宿主，由宿主追加进 rpg/dice.log。
    // 明骰、暗骰都送，暗骰那条由宿主打上 blind 标记（tag 换 [骰盘·KP暗骰] + 行尾 ｜ blind）。
    // 暗骰的纪律不在这里打折：真值本来就是这个页面算出来的，只是面板上不说。
    var HOST_PATH = '/dsh-dice-panel/roll'

    /** 最后一次投递的状态。面板不显示它，只给自测和控制台看。 */
    var lastPost = { ok: null, info: '未投递' }

    function postRoll(res) {
      if (!res) return
      var send = (typeof fetch === 'function') ? fetch : null
      if (!send) { lastPost = { ok: false, info: '这个环境没有 fetch' }; return }
      var body = JSON.stringify({
        label: res.label, target: res.target, v: res.v, level: res.lv,
        dice: '1D100', tag: res.tag, mode: res.mode, blind: !!res.blind,
      })
      try {
        send(HOST_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          keepalive: true,   // 掷完就切走，也不至于把这一投掐掉
        }).then(function (r) {
          lastPost = { ok: r.ok, info: 'HTTP ' + r.status }
          if (!r.ok) console.warn('[骰盘] 落盘失败：宿主返回 ' + r.status + '（改过 lib/index.js 要重启 DSH 才生效）')
        }, function (e) {
          lastPost = { ok: false, info: String((e && e.message) || e) }
          console.warn('[骰盘] 落盘失败：' + lastPost.info + '（宿主路由要重启 DSH 才会出现）')
        })
      } catch (e) {
        lastPost = { ok: false, info: String((e && e.message) || e) }
        console.warn('[骰盘] 落盘失败：' + lastPost.info)
      }
    }

    // KP 推的检定。我在回复开头写一个标记，面板读出来、自动填好参数。
    //    ［骰 侦查 55］        ［骰 聆听 40 奖1］        ［骰 潜行 30 罚1］
    //    ［暗骰 侦查 55］      ［骰 侦查 55 暗］          —— 两种暗骰写法等价
    // 预览有界（约 120 字），所以标记必须落在回复开头。
    var PUSH_RE = /［(暗)?骰\s+([^0-9］\s]+?)\s*(\d{1,3})(?:\s*([奖罚])\s*(\d))?(?:\s*(暗|盲))?\s*］/

    function parsePush(text) {
      var pm = text ? String(text).match(PUSH_RE) : null
      if (!pm) return null
      return {
        label: pm[2],
        target: parseInt(pm[3], 10),
        bonus: pm[4] === '奖' ? parseInt(pm[5], 10) : 0,
        pen: pm[4] === '罚' ? parseInt(pm[5], 10) : 0,
        mode: (pm[1] || pm[6]) ? 'blind' : 'open',
        raw: pm[0],
      }
    }

    exports.__engine = {
      rnd: rnd, d100: d100, levelOf: levelOf, cocRoll: cocRoll,
      resolveRoll: resolveRoll, draftOf: draftOf, parsePush: parsePush,
      BLIND_SAY: BLIND_SAY, BLIND_CARD: BLIND_CARD,
      postRoll: postRoll, HOST_PATH: HOST_PATH, lastPostOf: function () { return lastPost },
    }

    // ── 视觉 ──

    var C = {
      ok: '#4f9e63', hard: '#c9962c', extreme: '#3f9aa8',
      crit: '#8e6bc4', fail: '#c0603f', critfail: '#a02f2f',
    }
    var ACCENT = '#c8873f'

    var CSS = [
      '@keyframes diceSpin{0%{transform:translateY(-7px) scale(1.09);opacity:.4}100%{transform:translateY(0) scale(1);opacity:1}}',
      '@keyframes diceLand{0%{transform:scale(1.42)}55%{transform:scale(.93)}100%{transform:scale(1)}}',
      '.dice-spin{animation:diceSpin .1s linear both}',
      '.dice-land{animation:diceLand .34s cubic-bezier(.2,1.4,.4,1) both}',
    ].join('')

    var S = {
      wrap: {
        padding: '18px 18px 22px',
        fontFamily: 'ui-monospace, Consolas, "Microsoft YaHei", monospace',
        fontSize: '14px', lineHeight: 1.65,
      },
      title: {
        fontSize: '15px', fontWeight: 700, letterSpacing: '.3em',
        textAlign: 'center', marginBottom: '18px',
      },
      seg: {
        display: 'flex', marginBottom: '12px', overflow: 'hidden',
        border: '1px solid rgba(127,127,127,0.35)', borderRadius: '4px',
      },
      segBtn: {
        flex: 1, font: 'inherit', fontSize: '13px', padding: '7px 0', cursor: 'pointer',
        background: 'transparent', color: 'inherit', opacity: 0.6, border: 'none',
      },
      segOn: { background: ACCENT, color: '#fff', opacity: 1, fontWeight: 700 },
      blindHint: { fontSize: '11.5px', opacity: 0.55, margin: '-4px 0 12px', lineHeight: 1.6 },
      blindCard: {
        fontSize: '21px', fontWeight: 700, letterSpacing: '.22em',
        lineHeight: '1.7', opacity: 0.72,
      },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '9px' },
      wide: { gridColumn: '1 / -1' },
      field: { minWidth: 0 },
      lab: { display: 'block', fontSize: '12px', opacity: 0.55, letterSpacing: '.1em', marginBottom: '5px' },
      input: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '18px',
        padding: '8px 10px', textAlign: 'center', fontWeight: 700,
        background: 'rgba(127,127,127,0.07)', color: 'inherit',
        border: '1px solid rgba(127,127,127,0.35)', borderRadius: '4px', outline: 'none',
      },
      inputText: { textAlign: 'left', fontWeight: 400 },
      go: {
        width: '100%', font: 'inherit', fontSize: '17px', fontWeight: 700,
        letterSpacing: '.4em', padding: '13px 0', marginTop: '5px', cursor: 'pointer',
        color: '#fff', background: ACCENT, border: 'none', borderRadius: '4px',
      },
      goOff: { opacity: 0.55, cursor: 'default' },
      card: {
        marginTop: '16px', padding: '20px 16px 18px', textAlign: 'center',
        border: '1px solid rgba(127,127,127,0.28)', borderRadius: '6px',
        background: 'rgba(127,127,127,0.05)',
      },
      num: { fontSize: '58px', fontWeight: 700, lineHeight: '1.05', letterSpacing: '-.02em' },
      pill: {
        display: 'inline-block', marginTop: '10px', padding: '3px 15px',
        fontSize: '16px', fontWeight: 700, letterSpacing: '.1em',
        borderRadius: '13px', color: '#fff',
      },
      meta: { marginTop: '12px', fontSize: '13px', opacity: 0.6, lineHeight: 1.75 },
      ghost: {
        marginTop: '14px', font: 'inherit', fontSize: '14px', padding: '8px 20px',
        cursor: 'pointer', background: 'transparent', color: ACCENT,
        border: '1px solid ' + ACCENT, borderRadius: '4px',
      },
      empty: { marginTop: '16px', textAlign: 'center', fontSize: '13px', opacity: 0.45, padding: '22px 0' },
      histWrap: { marginTop: '20px' },
      histHead: { fontSize: '12px', opacity: 0.5, letterSpacing: '.16em', marginBottom: '8px' },
      histRow: {
        display: 'flex', gap: '9px', alignItems: 'baseline',
        padding: '5px 0', borderTop: '1px dotted rgba(127,127,127,0.3)', fontSize: '13px',
      },
      histNum: { fontWeight: 700, minWidth: '30px', textAlign: 'right', fontSize: '14px' },
      histTxt: { flex: 1, opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      histTime: { fontSize: '11px', opacity: 0.4 },
      note: { color: C.fail, fontSize: '13px', marginTop: '9px' },
      tip: {
        marginBottom: '13px', padding: '9px 12px', fontSize: '13px',
        borderLeft: '3px solid ' + ACCENT, background: 'rgba(200,135,63,.10)',
      },
      sec: { marginBottom: '15px' },
      secHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' },
      secTitle: { fontSize: '11px', opacity: 0.55, letterSpacing: '.16em' },
      mini: {
        font: 'inherit', fontSize: '11px', padding: '2px 9px', cursor: 'pointer',
        background: 'transparent', color: 'inherit', opacity: 0.6,
        border: '1px solid rgba(127,127,127,.4)', borderRadius: '3px',
      },
      chips: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      chip: {
        display: 'inline-flex', gap: '7px', alignItems: 'baseline',
        padding: '5px 12px', font: 'inherit', fontSize: '13px', cursor: 'pointer',
        color: 'inherit', background: 'rgba(127,127,127,.06)',
        border: '1px solid rgba(127,127,127,.32)', borderRadius: '15px',
      },
      chipV: { fontWeight: 700, color: ACCENT },
      ta: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '13px',
        minHeight: '100px', padding: '8px 10px', resize: 'vertical',
        background: 'rgba(127,127,127,.07)', color: 'inherit',
        border: '1px solid rgba(127,127,127,.35)', borderRadius: '4px', outline: 'none',
      },
      taHint: { fontSize: '11px', opacity: 0.5, marginTop: '5px', lineHeight: 1.5 },
      tipTag: {
        display: 'inline-block', marginRight: '8px', padding: '1px 7px',
        fontSize: '10px', letterSpacing: '.1em', color: '#fff',
        background: ACCENT, borderRadius: '3px',
      },
    }

    function tone2color(t) { return C[t] || C.ok }

    function ts() {
      var t = new Date()
      return ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2)
    }

    // 跳动节奏：先快后慢，像真的骰子停下来
    var BEATS = [55, 60, 65, 75, 85, 100, 120, 150]

    // ── 技能表：点一下就掷 ──
    // 存浏览器本地（跟着这个源活），编辑一次就一直在。

    var SKILL_KEY = 'dsh-dice-panel-skills'

    var DEFAULT_SKILLS = [
      { n: '侦查', v: 55 }, { n: '聆听', v: 45 }, { n: '图书馆使用', v: 60 },
      { n: '潜行', v: 40 }, { n: '话术', v: 50 }, { n: '闪避', v: 45 },
    ]

    function loadSkills() {
      try {
        var raw = localStorage.getItem(SKILL_KEY)
        if (!raw) return DEFAULT_SKILLS
        var arr = JSON.parse(raw)
        if (!Array.isArray(arr) || !arr.length) return DEFAULT_SKILLS
        var out = []
        for (var i = 0; i < arr.length; i++) {
          var x = arr[i]
          if (x && x.n) out.push({ n: String(x.n), v: parseInt(x.v, 10) || 0 })
        }
        return out.length ? out : DEFAULT_SKILLS
      } catch (e) { return DEFAULT_SKILLS }
    }

    function saveSkills(list) {
      try { localStorage.setItem(SKILL_KEY, JSON.stringify(list)) } catch (e) { /* 忽略 */ }
    }

    /** 「名字 值」每行一条 <-> 技能数组。 */
    function skillsToText(list) {
      var lines = []
      for (var i = 0; i < list.length; i++) lines.push(list[i].n + ' ' + list[i].v)
      return lines.join('\n')
    }
    function textToSkills(text) {
      var out = []
      var lines = String(text || '').split(/\r?\n/)
      for (var i = 0; i < lines.length; i++) {
        var m = lines[i].trim().match(/^(.+?)\s+(\d{1,3})$/)
        if (m) out.push({ n: m[1].trim(), v: parseInt(m[2], 10) })
      }
      return out
    }

    // ── 组件 ──

    function DiceBody(props) {
      var useState = React.useState
      var useRef = React.useRef
      var useEffect = React.useEffect
      var inputActions = props && props.inputActions
      // 输入框草稿（只读）。掷完如果它是空的，就自动把结果填进去。
      var useInput = (props && props.useInput) || function () { return '' }
      var draftNow = useInput(function (s) { return (s && s.draft) || '' })
      var draftRef = useRef('')
      draftRef.current = draftNow

      var st = useState({
        label: '侦查', target: 55, bonus: 0, pen: 0, res: null, hist: [], note: '',
        skills: loadSkills(), editing: false, mode: 'open',
      })
      var s = st[0], set = st[1]

      var anim = useState({ rolling: false, tick: 0, landed: false, blind: false })
      var a = anim[0], setAnim = anim[1]

      var timer = useRef(null)
      useEffect(function () {
        return function () { if (timer.current) clearTimeout(timer.current) }
      }, [])

      // 读会话：每轮的 prompt / response 预览。KP 推的检定就靠它传过来。
      // 兜底成假 hook，保证 hook 调用次数稳定。
      var useChat = (props && props.useChat) || function () { return [] }
      var EMPTY = []
      var turns = useChat(
        function (s) { return (s && s.navigation) ? s.navigation.items() : EMPTY },
        function (a, b) {
          if (a === b) return true
          if (!a || !b || a.length !== b.length) return false
          return a.length === 0 || a[a.length - 1] === b[b.length - 1]
        },
      )
      // 往最近几轮里找最后一个「KP 推」的标记。
      // 只读最后一轮是不够的——玩家一开口，上一轮就被挤掉了，推了个寂寞。
      var kpAsked = ''
      if (turns && turns.length) {
        var from = Math.max(0, turns.length - 8)
        for (var ti = turns.length - 1; ti >= from; ti--) {
          var tresp = (turns[ti] && turns[ti].response) || ''
          if (tresp.indexOf('［骰') >= 0) { kpAsked = tresp; break }
          if (ti === turns.length - 1) kpAsked = tresp
        }
      }

      // KP 推的检定（含明/暗档）。解析在模块作用域的 parsePush 里，这里只管用。
      var pushed = kpAsked ? parsePush(kpAsked) : null

      var lastPush = useRef('')
      useEffect(function () {
        if (!pushed || pushed.raw === lastPush.current) return
        lastPush.current = pushed.raw
        patch({
          label: pushed.label, target: pushed.target, bonus: pushed.bonus, pen: pushed.pen,
          mode: pushed.mode, note: '',
        })
      }, [pushed ? pushed.raw : ''])

      /** 函数式更新：动画期间连着调也不会丢字段。 */
      function patch(part) {
        set(function (prev) {
          var next = {}
          for (var k in prev) next[k] = prev[k]
          for (var k2 in part) next[k2] = part[k2]
          return next
        })
      }

      function doRoll(ev) {
        if (a.rolling) return
        // ⚠ onClick 会把事件对象当第一个参数塞进来。
        // 只有 target 是数字的才当参数用，否则一律读表单。
        var over = (ev && typeof ev === 'object' && typeof ev.target === 'number') ? ev : null
        var target = parseInt(over ? over.target : s.target, 10)
        if (!target || target < 1 || target > 100) { patch({ note: '目标值要 1-100' }); return }
        var labelSrc = over ? over.label : s.label
        var mode = (over && over.mode) || s.mode

        // 真值先定死，再开始跳。暗骰只是不往面板上写，算的还是同一颗骰子。
        var res = resolveRoll({
          label: labelSrc, target: target, bonus: s.bonus, pen: s.pen, mode: mode,
        })
        // 按下那一刻就送宿主落盘（不等动画跑完）：这条是硬通道，
        // 她中途切走 tab、动画被卸载，log 里也照样有这一颗。
        postRoll(res)

        var h = s.hist.slice(0, 9)
        h.unshift({
          v: res.v, lv: res.lv, tone: res.tone, label: res.label,
          target: res.target, t: ts(), blind: res.blind,
        })

        if (timer.current) clearTimeout(timer.current)
        patch({ note: '' })
        setAnim({ rolling: true, tick: rnd(100), landed: false, blind: res.blind })

        var i = 0
        function beat() {
          if (i >= BEATS.length) {
            timer.current = null
            patch({ res: res, hist: h })
            setAnim({ rolling: false, tick: res.v, landed: true, blind: res.blind })
            // 输入框空着就自动填，省一次点击；她要是正在打字，就不动它。
            // 暗骰填的是「（KP 暗骰）」——完整结果不出浏览器，面板上也看不见。
            if (!draftRef.current && inputActions && typeof inputActions.setDraft === 'function') {
              try { inputActions.setDraft(draftOf(res)) } catch (e) { /* 忽略 */ }
            }
            return
          }
          setAnim({ rolling: true, tick: rnd(100), landed: false, blind: res.blind })
          timer.current = setTimeout(beat, BEATS[i])
          i++
        }
        timer.current = setTimeout(beat, BEATS[0])
      }

      function pushToInput() {
        if (!s.res) return
        if (!inputActions || typeof inputActions.setDraft !== 'function') {
          patch({ note: '拿不到输入框接口（inputActions 缺失）' }); return
        }
        try { inputActions.setDraft(draftOf(s.res)); patch({ note: '' }) }
        catch (e) { patch({ note: '写入失败：' + e.message }) }
      }

      var K = []
      K.push(React.createElement('style', { key: 'css' }, CSS))
      K.push(React.createElement('div', { key: 'title', style: S.title }, '骰盘'))

      // 分档开关。KP 推的标记也走这里改档（见上面的 pushed 副作用）。
      K.push(React.createElement('div', { key: 'mode', style: S.seg },
        React.createElement('button', {
          style: Object.assign({}, S.segBtn, s.mode === 'blind' ? null : S.segOn),
          onClick: function () { patch({ mode: 'open' }) },
        }, '明骰'),
        React.createElement('button', {
          style: Object.assign({}, S.segBtn, s.mode === 'blind' ? S.segOn : null),
          onClick: function () { patch({ mode: 'blind' }) },
        }, '暗骰')))
      if (s.mode === 'blind') {
        K.push(React.createElement('div', { key: 'mhint', style: S.blindHint },
          '暗骰：面板只留一句「KP 掷了一次」，输入框只填「（KP 暗骰）」。'))
      }

      if (pushed) {
        K.push(React.createElement('div', { key: 'ktip', style: S.tip },
          React.createElement('span', { style: S.tipTag }, pushed.mode === 'blind' ? 'KP 推 · 暗骰' : 'KP 推'),
          pushed.label + '　目标 ' + pushed.target +
            (pushed.bonus ? '　奖励骰 ' + pushed.bonus : '') +
            (pushed.pen ? '　惩罚骰 ' + pushed.pen : '')))
      }

      // 技能：点一下直接掷
      var skillNodes = []
      for (var si = 0; si < s.skills.length; si++) {
        skillNodes.push(React.createElement('button', {
          key: 'sk' + si,
          style: S.chip,
          onClick: (function (sk) {
            return function () {
              patch({ label: sk.n, target: sk.v })
              doRoll({ label: sk.n, target: sk.v })
            }
          })(s.skills[si]),
        },
          s.skills[si].n,
          React.createElement('span', { style: S.chipV }, String(s.skills[si].v))))
      }

      K.push(React.createElement('div', { key: 'skills', style: S.sec },
        React.createElement('div', { style: S.secHead },
          React.createElement('span', { style: S.secTitle }, '技能'),
          React.createElement('button', {
            style: S.mini,
            onClick: function () {
              if (s.editing) { patch({ editing: false }); saveSkills(s.skills) }
              else { patch({ editing: true, skText: skillsToText(s.skills) }) }
            },
          }, s.editing ? '收起' : '编辑')),
        s.editing
          ? React.createElement('div', null,
            React.createElement('textarea', {
              style: S.ta,
              value: s.skText !== undefined ? s.skText : skillsToText(s.skills),
              onChange: function (e) {
                var txt = e.target.value
                var list = textToSkills(txt)
                patch(list.length ? { skText: txt, skills: list } : { skText: txt })
                if (list.length) saveSkills(list)
              },
            }),
            React.createElement('div', { style: S.taHint }, '每行一条：「技能名 目标值」。改完立刻生效，存在本地。'))
          : React.createElement('div', { style: S.chips }, skillNodes)))

      K.push(React.createElement('div', { key: 'form', style: S.grid },
        React.createElement('div', { key: 'f1', style: S.wide },
          React.createElement('label', { style: S.lab }, '检定'),
          React.createElement('input', {
            style: Object.assign({}, S.input, S.inputText), value: s.label,
            onChange: function (e) { patch({ label: e.target.value }) }, placeholder: '侦查',
          })),
        React.createElement('div', { key: 'f2', style: S.field },
          React.createElement('label', { style: S.lab }, '目标值'),
          React.createElement('input', {
            style: S.input, type: 'number', value: s.target,
            onChange: function (e) { patch({ target: e.target.value }) },
          })),
        React.createElement('div', { key: 'f3', style: S.field },
          React.createElement('label', { style: S.lab }, '奖励骰'),
          React.createElement('input', {
            style: S.input, type: 'number', min: 0, max: 2, value: s.bonus,
            onChange: function (e) { patch({ bonus: parseInt(e.target.value, 10) || 0 }) },
          })),
        React.createElement('div', { key: 'f4', style: S.field },
          React.createElement('label', { style: S.lab }, '惩罚骰'),
          React.createElement('input', {
            style: S.input, type: 'number', min: 0, max: 2, value: s.pen,
            onChange: function (e) { patch({ pen: parseInt(e.target.value, 10) || 0 }) },
          })),
        React.createElement('div', { key: 'f5', style: S.wide },
          React.createElement('button', {
            style: a.rolling ? Object.assign({}, S.go, S.goOff) : S.go,
            onClick: function () { doRoll() },
          }, a.rolling ? '…' : '掷'))))

      var r = s.res
      if (a.rolling) {
        K.push(React.createElement('div', { key: 'spin', style: S.card },
          React.createElement('div', {
            key: 'tick' + a.tick,
            className: 'dice-spin',
            style: Object.assign({}, S.num, { opacity: 0.7 }),
          }, a.blind ? '？' : String(a.tick))))
      } else if (r && r.blind) {
        // 暗骰：出目、等级、目标、困难线一概不写。留一句「KP 掷了一次」和要发的行。
        K.push(React.createElement('div', { key: 'res', style: S.card },
          React.createElement('div', {
            key: 'nb' + a.landed,
            className: a.landed ? 'dice-land' : '',
            style: S.blindCard,
          }, BLIND_CARD),
          React.createElement('button', { style: S.ghost, onClick: pushToInput }, '填进输入框'),
          (s.note ? React.createElement('div', { style: S.note }, s.note) : null)))
      } else if (r) {
        var col = tone2color(r.tone)
        K.push(React.createElement('div', { key: 'res', style: S.card },
          React.createElement('div', {
            key: 'n' + r.v + a.landed,
            className: a.landed ? 'dice-land' : '',
            style: Object.assign({}, S.num, { color: col }),
          }, String(r.v)),
          React.createElement('div', null,
            React.createElement('span', { style: Object.assign({}, S.pill, { background: col }) }, r.lv)),
          React.createElement('div', { style: S.meta },
            (r.label ? r.label + '　' : '') + '目标 ' + r.target + (r.tag ? '　' + r.tag : ''),
            React.createElement('br'),
            '困难线 ' + Math.floor(r.target / 2) + '　极难线 ' + Math.floor(r.target / 5)),
          React.createElement('button', { style: S.ghost, onClick: pushToInput }, '填进输入框'),
          (s.note ? React.createElement('div', { style: S.note }, s.note) : null)))
      } else {
        K.push(React.createElement('div', { key: 'empty', style: S.empty },
          s.note ? React.createElement('span', { style: S.note }, s.note) : '填目标值，然后掷'))
      }

      if (s.hist.length) {
        var rows = []
        for (var i2 = 0; i2 < s.hist.length; i2++) {
          var x = s.hist[i2]
          rows.push(React.createElement('div', { key: 'h' + i2, style: S.histRow },
            React.createElement('span', {
              style: Object.assign({}, S.histNum, x.blind
                ? { opacity: 0.5, letterSpacing: '.1em' }
                : { color: tone2color(x.tone) }),
            }, x.blind ? '暗' : String(x.v)),
            React.createElement('span', { style: S.histTxt }, x.blind
              ? BLIND_CARD
              : ((x.label ? x.label + ' ' : '') + x.target + ' · ' + x.lv)),
            React.createElement('span', { style: S.histTime }, x.t)))
        }
        K.push(React.createElement('div', { key: 'hist', style: S.histWrap },
          React.createElement('div', { style: S.histHead }, '这一局'), rows))
      }

      return React.createElement('div', { style: S.wrap }, K)
    }

    // ─────────────────────────────────────────────
    // 角色卡（泰拉：COC 骨架 + 源石机制）
    //   SAN 整块换成「生理耐受 + 侵蚀度」；生理耐受 = CON 本身。
    //   技能不在这里——跟骰盘共用一份（SKILL_KEY），填一次两边都用。
    // ─────────────────────────────────────────────

    var SHEET_ID = 'dsh-dice-panel-sheet'
    var SHEET_KEY = 'dsh-dice-panel-sheet'

    var ATTR_DEF = [
      ['STR', '力量'], ['CON', '体质'], ['SIZ', '体型'], ['DEX', '敏捷'],
      ['APP', '外貌'], ['INT', '智力'], ['POW', '意志'], ['EDU', '教育'],
      ['ARTS', '源石适性'],
    ]

    /** 泰拉种族表。修正值按 rules.md 第九节；「萨米主体是埃拉菲亚」是官方设定。 */
    /**
     * 源石技艺适应性（罗德岛对干员的分级，从高到低五档）。
     * 官方设定（《大地巡旅 · 源石技艺的适应性与独特性》）：先天决定、无法后天改变；
     * 有显著的种族差距；**矿石病感染者的适应性会随融合率提高而提高**——这是泰拉的代价机制。
     * 下面的数值修正是我编的（官方只给档位名，不给数字）。
     */
    var RACE_DEF = [
      ['', '未定', ''],
      ['埃拉菲亚', '鹿', '萨米的主体种族。敏捷 +5、外貌 +5'],
      ['萨卡兹', '源石亲和', '萨米那支是独眼巨人。体质 +5，源石技艺相关判定吃奖励骰'],
      ['乌萨斯', '熊', '邻国，边境常见。体型 +5、力量 +5，敏捷 −5'],
      ['菲林', '猫', '各地都有。敏捷 +5，力量 −5'],
      ['黎博利', '鸟', '北地多雪鸮。敏捷 +5，体质 −5'],
      ['卡普里尼', '羊', '源石技艺适应性公认好，相关判定吃奖励骰'],
      ['鲁珀', '狼', '力量 +5、意志 +5'],
      ['沃尔珀', '狐', '外貌 +5、敏捷 +5'],
      ['佩洛', '犬', '体质 +5'],
      ['库兰塔', '马', '敏捷 +5、力量 +5'],
      ['瓦伊凡', '龙', '少见。力量 +10，外貌 −5'],
      ['阿戈尔', '水族', '在这一带罕见。体质 +5'],
      ['其他', '', '报名字，现场定'],
    ]

    var SHEET_DEFAULT = {
      name: '', concept: '',
      STR: 40, CON: 40, SIZ: 40, DEX: 40, APP: 40, INT: 40, POW: 40, EDU: 40, ARTS: 40,
      race: '', oripathy: 0, hurt: 0, gear: '',
    }

    function loadSheet() {
      try {
        var raw = localStorage.getItem(SHEET_KEY)
        if (!raw) return Object.assign({}, SHEET_DEFAULT)
        var o = JSON.parse(raw) || {}
        var out = {}
        for (var k in SHEET_DEFAULT) out[k] = (o[k] === undefined) ? SHEET_DEFAULT[k] : o[k]
        return out
      } catch (e) { return Object.assign({}, SHEET_DEFAULT) }
    }
    function saveSheet(v) { try { localStorage.setItem(SHEET_KEY, JSON.stringify(v)) } catch (e) { /* 忽略 */ } }

    /** 体格与伤害加值（COC 7 版表，按 STR+SIZ）。 */
    function buildOf(str, siz) {
      var s = str + siz
      if (s < 65) return { db: '-2', build: -2 }
      if (s < 85) return { db: '-1', build: -1 }
      if (s < 125) return { db: '0', build: 0 }
      if (s < 165) return { db: '+1D4', build: 1 }
      if (s < 205) return { db: '+1D6', build: 2 }
      return { db: '+2D6', build: 3 }
    }

    var SS = {
      wrap: {
        padding: '18px 18px 22px',
        fontFamily: 'ui-monospace, Consolas, "Microsoft YaHei", monospace',
        fontSize: '14px', lineHeight: 1.65,
      },
      title: { fontSize: '15px', fontWeight: 700, letterSpacing: '.3em', textAlign: 'center', marginBottom: '18px' },
      name: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '17px', fontWeight: 700,
        padding: '8px 10px', background: 'rgba(127,127,127,.07)', color: 'inherit',
        border: '1px solid rgba(127,127,127,.35)', borderRadius: '4px', outline: 'none',
      },
      sel: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '14px',
        marginTop: '7px', padding: '7px 10px', background: 'rgba(127,127,127,.07)',
        color: 'inherit', border: '1px solid rgba(127,127,127,.35)',
        borderRadius: '4px', outline: 'none', colorScheme: 'dark',
      },
      opt: { color: '#e8e8ea', background: '#24262c' },
      raceNote: { fontSize: '11.5px', opacity: 0.6, marginTop: '5px', lineHeight: 1.5 },
      concept: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '12.5px',
        marginTop: '7px', padding: '6px 10px', background: 'rgba(127,127,127,.05)', color: 'inherit',
        border: '1px solid rgba(127,127,127,.25)', borderRadius: '4px', outline: 'none',
      },
      sec: { marginTop: '18px' },
      secTitle: { fontSize: '11px', opacity: 0.55, letterSpacing: '.16em', marginBottom: '8px' },
      attrGrid: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '7px' },
      attrCell: { textAlign: 'center' },
      attrLab: { fontSize: '10.5px', opacity: 0.55, letterSpacing: '.08em', marginBottom: '3px' },
      attrIn: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '17px', fontWeight: 700,
        textAlign: 'center', padding: '6px 2px', background: 'rgba(127,127,127,.07)', color: 'inherit',
        border: '1px solid rgba(127,127,127,.3)', borderRadius: '4px', outline: 'none',
      },
      sumRow: {
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
        marginTop: '9px', padding: '7px 10px', fontSize: '12.5px',
        border: '1px solid rgba(127,127,127,.25)', borderRadius: '4px',
        background: 'rgba(127,127,127,.04)',
      },
      sumBad: { color: C.critfail, fontWeight: 700 },
      reset: {
        display: 'block', width: '100%', marginTop: '7px', padding: '6px 0',
        font: 'inherit', fontSize: '12px', cursor: 'pointer',
        background: 'transparent', color: 'inherit', opacity: 0.6,
        border: '1px solid rgba(127,127,127,.4)', borderRadius: '4px',
      },
      gear: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '13px',
        minHeight: '84px', padding: '8px 10px', resize: 'vertical',
        background: 'rgba(127,127,127,.07)', color: 'inherit',
        border: '1px solid rgba(127,127,127,.35)', borderRadius: '4px', outline: 'none',
      },
      der: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' },
      derCell: {
        padding: '9px 8px', textAlign: 'center',
        border: '1px solid rgba(127,127,127,.25)', borderRadius: '4px',
        background: 'rgba(127,127,127,.04)',
      },
      derLab: { fontSize: '10.5px', opacity: 0.55, letterSpacing: '.08em' },
      derVal: { fontSize: '19px', fontWeight: 700, marginTop: '2px' },
      orpRow: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' },
      orpCell: {
        padding: '10px 10px', borderLeft: '3px solid ' + C.critfail,
        background: 'rgba(160,47,47,.09)',
      },
      orpIn: {
        width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: '19px', fontWeight: 700,
        padding: '4px 8px', marginTop: '3px', background: 'transparent', color: 'inherit',
        border: '1px solid rgba(127,127,127,.35)', borderRadius: '4px', outline: 'none',
      },
      orpNote: { fontSize: '11px', opacity: 0.6, marginTop: '7px', lineHeight: 1.6 },
      hint: { fontSize: '11.5px', opacity: 0.5, marginTop: '10px', lineHeight: 1.6 },
    }

    function SheetBody() {
      var useState = React.useState
      var st = useState(loadSheet())
      var sh = st[0], set = st[1]

      function setField(k, v) {
        set(function (prev) {
          var n = {}
          for (var x in prev) n[x] = prev[x]
          n[k] = v
          saveSheet(n)
          return n
        })
      }

      var STR = parseInt(sh.STR, 10) || 0
      var CON = parseInt(sh.CON, 10) || 0
      var SIZ = parseInt(sh.SIZ, 10) || 0
      var POW = parseInt(sh.POW, 10) || 0
      var hp = Math.floor((CON + SIZ) / 10)
      var mp = Math.floor(POW / 5)
      var bd = buildOf(STR, SIZ)
      var orp = parseInt(sh.oripathy, 10) || 0
      var hurt = parseInt(sh.hurt, 10) || 0

      var total = 0
      for (var ai = 0; ai < ATTR_DEF.length; ai++) total += parseInt(sh[ATTR_DEF[ai][0]], 10) || 0
      var BUDGET = 360

      // 源石适性：买点属性，但它会长。超过 40 的部分每点扣一点生理耐受——
      // 类比 COC 的克苏鲁神话（神话每涨 1，SAN 上限掉 1）。越会施术，身体越压不住源石。
      var ARTS = parseInt(sh.ARTS, 10) || 0
      var artsOver = Math.max(0, ARTS - 40)
      var effCon = Math.max(0, CON - artsOver)

      function orpDice(endurance) {
        if (endurance <= 20) return 1
        if (endurance <= 70) return 2
        if (endurance <= 90) return 3
        return 4
      }
      var artsNote = '买点给到 40 就是「中级」——官方说大多数人是这一档。'
      if (artsOver > 0) {
        artsNote = '超买点 ' + artsOver + ' 点：生理耐受被扣到 ' + effCon + '（原 ' + CON + '）。'
      }

      var stage = orp >= 21 ? Math.ceil(orp / 20) - 1 : 0
      var orpNote
      if (orp <= 20) orpNote = '未触发判定。21 以上每次上升才要掷矿石病判定。'
      else if (orp >= 64) orpNote = '第 ' + stage + ' 阶段。64 以上无论耐受多高都自动失败——身体没有余量了。'
      else orpNote = '第 ' + stage + ' 阶段。矿石病判定掷 ' + orpDice(effCon) + ' 颗（看有效耐受 ' + effCon + '），用：roll.mjs orp ' + effCon + '@' + orp + '。'

      var K = []
      K.push(React.createElement('div', { key: 't', style: SS.title }, '角色'))

      K.push(React.createElement('input', {
        key: 'nm', style: SS.name, value: sh.name || '', placeholder: '名字',
        onChange: function (e) { setField('name', e.target.value) },
      }))
      K.push(React.createElement('input', {
        key: 'cp', style: SS.concept, value: sh.concept || '', placeholder: '一句话：你是干什么的，为什么在萨米',
        onChange: function (e) { setField('concept', e.target.value) },
      }))

      var cells = []
      for (var i = 0; i < ATTR_DEF.length; i++) {
        cells.push(React.createElement('div', { key: ATTR_DEF[i][0], style: SS.attrCell },
          React.createElement('div', { style: SS.attrLab }, ATTR_DEF[i][1]),
          React.createElement('input', {
            style: SS.attrIn, type: 'number', min: 1, max: 99, value: sh[ATTR_DEF[i][0]],
            onChange: (function (code) {
              return function (e) { setField(code, parseInt(e.target.value, 10) || 0) }
            })(ATTR_DEF[i][0]),
          })))
      }
      var raceOpts = []
      var raceNote = ''
      for (var ri = 0; ri < RACE_DEF.length; ri++) {
        var rdef = RACE_DEF[ri]
        var rlabel = rdef[0] ? rdef[0] + '（' + rdef[1] + '）' : rdef[0]
        raceOpts.push(React.createElement('option', { key: 'r' + ri, value: rdef[0], style: SS.opt }, rlabel))
        if ((sh.race || '') === rdef[0]) raceNote = rdef[2]
      }
      K.push(React.createElement('select', {
        key: 'race', style: SS.sel, value: sh.race || '',
        onChange: function (e) { setField('race', e.target.value) },
      }, raceOpts))
      if (raceNote) K.push(React.createElement('div', { key: 'rn', style: SS.raceNote }, raceNote))

      K.push(React.createElement('div', { key: 'attrs', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '属性'),
        React.createElement('div', { style: SS.attrGrid }, cells),
        React.createElement('div', { style: SS.sumRow },
          React.createElement('span', null, '购点总和'),
          React.createElement('span', { style: total > BUDGET ? SS.sumBad : null },
            total + ' / ' + BUDGET + '　' + (total > BUDGET ? '超出 ' + (total - BUDGET) : '余 ' + (BUDGET - total)))),
        React.createElement('button', {
          style: SS.reset,
          onClick: function () {
            var d = {}
            for (var rk in SHEET_DEFAULT) d[rk] = SHEET_DEFAULT[rk]
            set(function () { saveSheet(d); return d })
          },
        }, total > BUDGET ? '全部重置为 40' : '清空重来')))

      K.push(React.createElement('div', { key: 'gear', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '携带'),
        React.createElement('textarea', {
          style: SS.gear, value: sh.gear || '', placeholder: '每行一件。\n冻原用的短铳和两匣弹\n防风灯、火绒\n努卡给的干苔麦饼',
          onChange: function (e) { setField('gear', e.target.value) },
        })))

      var der = [
        ['HP', Math.max(0, hp - hurt) + ' / ' + hp],
        ['MP', String(mp)],
        ['DB / 体格', bd.db + ' / ' + bd.build],
        ['有效耐受', String(effCon)],
      ]
      var dCells = []
      for (var j = 0; j < der.length; j++) {
        dCells.push(React.createElement('div', { key: 'd' + j, style: SS.derCell },
          React.createElement('div', { style: SS.derLab }, der[j][0]),
          React.createElement('div', { style: SS.derVal }, der[j][1])))
      }
      K.push(React.createElement('div', { key: 'der', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '衍生（自动算）'),
        React.createElement('div', { style: SS.der }, dCells)))

      K.push(React.createElement('div', { key: 'orp', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '源石'),
        React.createElement('div', { style: SS.orpRow },
          React.createElement('div', { style: SS.orpCell },
            React.createElement('div', { style: SS.derLab }, artsOver > 0 ? '有效耐受（已扣 ' + artsOver + '）' : '生理耐受（= 体质）'),
            React.createElement('div', { style: SS.derVal }, String(effCon))),
          React.createElement('div', { style: SS.orpCell },
            React.createElement('div', { style: SS.derLab }, '侵蚀度'),
            React.createElement('input', {
              style: SS.orpIn, type: 'number', min: 0, max: 99, value: sh.oripathy,
              onChange: function (e) { setField('oripathy', parseInt(e.target.value, 10) || 0) },
            }))),
        React.createElement('div', { style: SS.raceNote }, artsNote),
        React.createElement('div', { style: SS.orpNote }, orpNote),
        React.createElement('div', { style: SS.hint },
          '受伤填在下面的扣血格里。改了体质或侵蚀度，HP 和判定提示会跟着变。')))

      K.push(React.createElement('div', { key: 'hurt', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '当前受伤'),
        React.createElement('input', {
          style: SS.attrIn, type: 'number', min: 0, max: 99, value: sh.hurt,
          onChange: function (e) { setField('hurt', parseInt(e.target.value, 10) || 0) },
        })))

      K.push(React.createElement('div', { key: 'sk', style: SS.sec },
        React.createElement('div', { style: SS.secTitle }, '技能'),
        React.createElement('div', { style: SS.hint },
          '技能在「骰盘」那个 tab 里，两边共用同一份——这里填了那边就有，点一下直接掷。')))

      return React.createElement('div', { style: SS.wrap }, K)
    }

    // ── 注册 ──

    // 自测口子（_tmp/verify-dice-blind.mjs 用）：把组件本体露出来。
    exports.__parts = { DiceBody: DiceBody, SheetBody: SheetBody }

    exports.apply = function (ctx) {
      var slots = ctx.get('slots')
      var tabs = ctx.get('sidebarRightTabs')
      if (!slots || !tabs) return

      ctx.effect(() => tabs.register({
        id: TYPE_ID, kind: KIND, multiple: false,
        title: () => '骰盘',
        guide: [{ id: 'dice', title: () => '骰盘', description: () => '掷骰子，结果回填输入框' }],
      }), 'dsh-dice-panel.type')

      ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
        { name: 'sidebar.right.pane.tab', key: TYPE_ID }, DiceBody,
      )), 'dsh-dice-panel.body')

      // 角色卡（泰拉）
      ctx.effect(() => tabs.register({
        id: SHEET_ID, kind: 'sheet', multiple: false,
        title: () => '角色',
        guide: [{ id: 'sheet', title: () => '角色', description: () => '泰拉角色卡：属性、衍生、源石' }],
      }), 'dsh-dice-panel.sheet-type')

      ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
        { name: 'sidebar.right.pane.tab', key: SHEET_ID }, SheetBody,
      )), 'dsh-dice-panel.sheet-body')
    }

    return module.exports
  }
})
