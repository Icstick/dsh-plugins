// dsh-chibi-decor v6 —— DSH Web GUI 装饰（host 半侧）
// - 配置读取双兼容：dsh ≤ 0.1.6 走注册的 settings 命名空间（settings.yaml）；
//   dsh ≥ 0.1.7 删掉了 settings.register/get，同样的字段改由本插件自己的
//   Config（profile patch）承载 —— 见 getCfg 的说明
// - 图片路由：/dsh-chibi/img?k=wall|girl —— 配置的本地路径或 URL 或内置默认
// - tapIndex 注入：壁纸层 CSS + 装饰 JS（内含启动配置 BOOT_CFG）
//
// ⚠ 该 tapIndex 回调在**每个索引请求**里执行：它一旦抛错，dsh 的 webserver
// 兜底守卫会把整个页面请求答成 400（0.1.7 上曾因 settings.get 不存在导致
// GUI 完全打不开），所以这里任何取值都必须容错。
import { createGuard, attachConnection } from '../../../_shared/guard.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-chibi-decor'

export const NS = 'chibi-decor'

export const DEFAULTS = {
  // 三栏底板不透明度（%）：0=完全透明（壁纸全透过去），40=一层薄底板，100=实心
  sidebarTint: 40,
  contentTint: 0,
  dockTint: 0,
  wallEnabled: true,
  wallPath: '',
  wallMode: 'cover',
  wallPosition: 'center',
  wallOpacityLight: 42,
  wallOpacityDark: 90,
  girlEnabled: true,
  girlPath: '',
  girlSize: 44,
  girlOpacityLight: 96,
  girlOpacityDark: 96,
}

/**
 * 标记「可热改」字段：dsh 0.1.7 的配置表单只展示 `.volatile()` 字段；
 * 老 schemastery（3.18.2 及更早）没有这个方法，此时原样返回，保持 0.1.6 行为。
 */
const live = (schema) => (typeof schema.volatile === 'function' ? schema.volatile() : schema)

export const Config = z.object({
  sidebarTint: live(z.number().min(0).max(100).default(DEFAULTS.sidebarTint)),
  contentTint: live(z.number().min(0).max(100).default(DEFAULTS.contentTint)),
  dockTint: live(z.number().min(0).max(100).default(DEFAULTS.dockTint)),
  wallEnabled: live(z.boolean().default(DEFAULTS.wallEnabled)),
  wallPath: live(z.string().default(DEFAULTS.wallPath)),
  wallMode: live(z.union(['cover', 'contain', 'fill']).default(DEFAULTS.wallMode)),
  wallPosition: live(z.union(['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']).default(DEFAULTS.wallPosition)),
  wallOpacityLight: live(z.number().min(0).max(100).default(DEFAULTS.wallOpacityLight)),
  wallOpacityDark: live(z.number().min(0).max(100).default(DEFAULTS.wallOpacityDark)),
  girlEnabled: live(z.boolean().default(DEFAULTS.girlEnabled)),
  girlPath: live(z.string().default(DEFAULTS.girlPath)),
  girlSize: live(z.number().min(8).max(80).default(DEFAULTS.girlSize)),
  girlOpacityLight: live(z.number().min(0).max(100).default(DEFAULTS.girlOpacityLight)),
  girlOpacityDark: live(z.number().min(0).max(100).default(DEFAULTS.girlOpacityDark)),
})

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 桌面版遮挡诊断回传文件（渲染器 sendBeacon → 这里落盘；放 tmp 不污染仓库）
const DIAG_FILE = path.join(os.tmpdir(), 'dsh-chibi-decor-diag.jsonl')
const ASSET_DIR = path.join(PACKAGE_ROOT, 'assets')
const BUILTIN = { wall: path.join(ASSET_DIR, 'wall.webp'), girl: path.join(ASSET_DIR, 'dsh-girl.webp') }

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
}

/**
 * 读当前配置。来源按可用性二选一：
 *   1. dsh ≤ 0.1.6 —— `settings.get(NS)`：用户值在 settings.yaml 的注册命名空间里；
 *   2. dsh ≥ 0.1.7 —— 注册 API 已移除，用户值在本插件自己的 Config（profile patch）里，
 *      其中 volatile 字段是引用对象（`.get()`），保存后无需重挂载即可读到新值。
 * 任何异常都退回 DEFAULTS：本函数会被每个索引请求调用，抛错 = 整个 GUI 400。
 */
function getCfg(ctx, config) {
  try {
    const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
    if (settings !== undefined && typeof settings.get === 'function') {
      const section = settings.get(NS)
      return { ...DEFAULTS, ...(section === undefined || section === null ? {} : section) }
    }
    const out = { ...DEFAULTS }
    for (const [key, value] of Object.entries(config ?? {})) {
      out[key] = value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
    }
    return out
  } catch {
    return { ...DEFAULTS }
  }
}

// URL 小缓存（TTL 60s）；本地文件每次直读（mtime 变化自然生效）
const urlCache = new Map()
async function resolveImage(kind, rawPath) {
  const p = String(rawPath || '').trim()
  if (p === '') {
    return { bytes: fs.readFileSync(BUILTIN[kind]), type: 'image/webp' }
  }
  if (/^https?:\/\//i.test(p)) {
    const now = Date.now()
    const hit = urlCache.get('u:' + p)
    if (hit !== undefined && now - hit.at < 60000) return { bytes: hit.bytes, type: hit.type }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15000)
    try {
      const res = await fetch(p, { signal: ctrl.signal, redirect: 'follow' })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const bytes = Buffer.from(await res.arrayBuffer())
      const type = res.headers.get('content-type') || 'image/png'
      urlCache.set('u:' + p, { bytes, type, at: now })
      return { bytes, type }
    } finally {
      clearTimeout(timer)
    }
  }
  const abs = path.resolve(p)
  const bytes = fs.readFileSync(abs)
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream'
  return { bytes, type }
}

const DECOR_CSS = `
/* html 必须透明：body 背景一旦被 html 背景“扶住”，就会画在 z-index:-1 的壁纸之上 */
html{background:transparent!important}
/* 2026-09-30 更正（CDP 读桌面版 renderer 实测）：上一轮记录的 "BynINW_frameCol 铺满视口遮住壁纸"
   是误判 —— 打包产物里根本没有 frameCol 这个类。真正的遮挡者是布局列自己铺的底色。 */
html body [class*="_frame"]{background:transparent!important}
html body [data-phase]{background:transparent!important}
/* 2026-09-30 实测（CDP 读桌面版 renderer）：真正挡住壁纸的不是 _frame，而是布局列自己铺的
   底色 —— DIV.BynINW_centerCol(rgb(21,21,23)) / DIV.BynINW_sidebarCol(rgb(27,27,28))。
   哈希前缀随构建变、后缀稳定，故按后缀匹配；未知名字交给 buildJs 里的运行时扫描。 */
html body [class*="_centerCol"]{background:transparent!important}
html body [class*="_tabHost"]{background:transparent!important}
/* 侧栏不吃「透明」，吃一层薄底板（比例见 DEFAULTS.sidebarTint，默认 40%）——
   由 buildJs 在运行时按配置上色，这里不写死。 */
.dsh-wall{position:fixed;inset:0;z-index:-1;pointer-events:none}
.dsh-wall img{display:block;width:100%;height:100%}
.dsh-chibi-decor{position:fixed;left:0;bottom:0;height:44vh;z-index:100;pointer-events:auto;user-select:none;-webkit-user-select:none;cursor:grab;touch-action:none;opacity:.95}
.dsh-chibi-decor.dsh-chibi-dragging{cursor:grabbing}
.dsh-chibi-decor>img{display:block;height:100%;width:auto;max-width:none;pointer-events:none;-webkit-user-drag:none;filter:drop-shadow(0 8px 18px rgba(10,10,30,.20))}
body[data-ds-dark-theme] .dsh-chibi-decor>img{filter:drop-shadow(0 8px 18px rgba(0,0,0,.45))}
.dsh-chibi-decor.dsh-chibi-flip>img{transform:scaleX(-1)}
.dsh-chibi-decor.dsh-chibi-hint::after{content:'拖拽移动 · 滚轮缩放 · 双击还原';position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap;font:12px/1.5 sans-serif;color:#fff;background:rgba(20,24,40,.78);padding:3px 10px;border-radius:999px;pointer-events:none;opacity:0;transition:opacity .18s ease}
.dsh-chibi-decor.dsh-chibi-hint:hover::after{opacity:1}
`.trim();

// cfg = {wall:{enabled,path,mode,position,opacityLight,opacityDark}, girl:{enabled,path,size,opacityLight,opacityDark}}
function buildJs(cfg, css) {
  const boot = JSON.stringify(cfg).replace(/<\/script>/g, '<\\/script>')
  const decor = JSON.stringify(css)
  return `(()=>{
if(window.__dshChibiDecor)return
window.__dshChibiDecor=1
var POS_KEY='dsh-chibi-decor:pos'
function ls(k,d){try{var v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}}
function ss(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}
function isDark(){return document.body.hasAttribute('data-ds-dark-theme')}
var curCfg=${boot}
var DECOR_CSS=${decor}
var pos=ls(POS_KEY,{x:.14,y:0,h:null})

var wall=document.createElement('div');wall.className='dsh-wall'
wall.style.cssText='position:fixed;inset:0;z-index:-1;pointer-events:none'
var wi=document.createElement('img');wi.alt='';wi.draggable=false
wi.style.cssText='display:block;width:100%;height:100%'
wall.appendChild(wi);document.body.appendChild(wall)

var el=document.createElement('div');el.className='dsh-chibi-decor dsh-chibi-hint'
var gi=document.createElement('img');gi.alt='';gi.draggable=false
el.appendChild(gi);document.body.appendChild(el)

function wallImgUrl(){return '/dsh-chibi/img?k=wall&t='+Date.now()}
function girlImgUrl(){return '/dsh-chibi/img?k=girl&t='+Date.now()}
function applyAll(){
var d=isDark()
// 壁纸
if(curCfg.wall.enabled){
  wall.style.display=''
  wall.style.opacity=String((d?curCfg.wall.opacityDark:curCfg.wall.opacityLight)/100)
  wi.src=wallImgUrl()
  wi.style.objectFit=curCfg.wall.mode==='fill'?'fill':curCfg.wall.mode
  wi.style.objectPosition=curCfg.wall.position
}else{wall.style.display='none'}
// 立绘
if(curCfg.girl.enabled){
  el.style.display=''
  el.style.opacity=String((d?curCfg.girl.opacityDark:curCfg.girl.opacityLight)/100)
  gi.src=girlImgUrl()
}else{el.style.display='none'}
applyPos()
if(curCfg.wall&&curCfg.wall.enabled)applyTints(null)
}
function girlHeightFrac(){var h=pos.h;if(h==null)h=curCfg.girl.size/100;return Math.max(0.08,Math.min(0.8,h))}
function applyPos(){var vw=document.documentElement.clientWidth,vh=document.documentElement.clientHeight
var h=girlHeightFrac()
el.style.left=(pos.x*vw)+'px';el.style.bottom=(pos.y*vh)+'px';el.style.height=(h*vh)+'px'
el.classList.toggle('dsh-chibi-flip',(pos.x*vw+el.offsetWidth/2)<vw/2)}
function savePos(){ss(POS_KEY,pos)}
function resetPos(){pos={x:.14,y:0,h:null};applyPos();savePos()}
function onDown(e){if(e.button!==0&&e.pointerType==='mouse')return;el.classList.add('dsh-chibi-dragging')
var sx=e.clientX,sy=e.clientY,ox=pos.x,oy=pos.y
function onMove(ev){var vw=document.documentElement.clientWidth,vh=document.documentElement.clientHeight
var dx=ev.clientX-sx,dy=ev.clientY-sy
pos.x=Math.max(-0.1,Math.min(0.92,ox+dx/vw));pos.y=Math.max(-0.05,Math.min(0.9,oy-dy/vh));applyPos()}
function onUp(){el.classList.remove('dsh-chibi-dragging');window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',onUp);savePos()}
window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',onUp)}
function onWheel(e){e.preventDefault();var vh=document.documentElement.clientHeight
var h=girlHeightFrac()*(e.deltaY<0?1.1:0.9)
pos.h=Math.max(0.08,Math.min(0.8,h));applyPos();savePos()}
el.addEventListener('pointerdown',onDown);el.addEventListener('wheel',onWheel,{passive:false});el.addEventListener('dblclick',resetPos)

/* ---- 2026-09-30 桌面版：壁纸被不透明层遮住的运行时诊断 + 修复 ----
   ① 不再只依赖注入行：自己把 DECOR_CSS 塞进 head（桌面版走 IPC 注入，样式行若没落地就没有任何报错）
   ② 找出“铺满视口的不透明层”，直接把壁纸画到它身上 —— 不跟 z-index 争
   ③ 结果回报 /dsh-chibi/diag（sendBeacon）并备份进 localStorage
   注：本段代码位于模板字符串内，禁止出现反斜杠。 */
var COLUMNS=[['[class*="_sidebarCol"]','side'],['[class*="_centerCol"]','content'],['[class*="_rightbarCol"]','dock']]
var COLUMNS_ANY='[class*="_sidebarCol"],[class*="_centerCol"],[class*="_rightbarCol"]'
function trimSlash(s){while(s.length>0&&s.charAt(s.length-1)==='/')s=s.slice(0,-1);return s}
function applyTints(rep){
for(var c=0;c<COLUMNS.length;c++){
var key=COLUMNS[c][1],cel=document.querySelector(COLUMNS[c][0])
var t=Number(curCfg[key]&&curCfg[key].tint)
if(isNaN(t))t=0
if(cel===null){if(rep)rep.cols[key]='missing';continue}
try{
if(t<=0)cel.style.setProperty('background-color','transparent','important')
else cel.style.setProperty('background-color','color-mix(in srgb, '+baseColor()+' '+t+'%, transparent)','important')
if(rep)rep.cols[key]=t}catch(e){if(rep)rep.cols[key]='err'}}
}
function baseColor(){try{var p=document.createElement('div')
p.style.cssText='position:absolute;left:-9999px;top:0;width:1px;height:1px;background-color:var(--dsw-alias-bg-base)'
document.body.appendChild(p)
var c=getComputedStyle(p).backgroundColor;p.remove()
if(c&&c!=='rgba(0, 0, 0, 0)')return c}catch(e){}
return 'rgb(21,21,23)'}
function alphaOf(bg){if(!bg)return 0
var i=bg.indexOf('(');if(i<0)return bg==='transparent'?0:1
var j=bg.indexOf(')',i);var parts=bg.slice(i+1,j<0?bg.length:j).split(',')
if(parts.length<4)return 1
var a=parseFloat(parts[3]);return isNaN(a)?1:a}
function decorBase(){try{var t=window.__DSH_TRANSPORT__;if(t&&t.streamBaseUrl)return trimSlash(String(t.streamBaseUrl))}catch(e){}
try{var p=location.protocol;if(p==='http:'||p==='https:')return trimSlash(location.origin)}catch(e){}
return ''}
function ensureCss(){try{if(document.getElementById('dsh-chibi-decor-js'))return
var s=document.createElement('style');s.id='dsh-chibi-decor-js';s.textContent=DECOR_CSS
;(document.head||document.documentElement).appendChild(s)}catch(e){}}
function rectOf(el){try{var r=el.getBoundingClientRect();return[Math.round(r.width),Math.round(r.height)]}catch(e){return null}}
function fixLayers(){
var vw=document.documentElement.clientWidth,vh=document.documentElement.clientHeight
var rep={proto:String(location.protocol),href:String(location.href).slice(0,140),vw:vw,vh:vh,dpr:window.devicePixelRatio||1,wall:null,cands:[],stack:[],painted:0}
var wallEl=document.querySelector('.dsh-wall')
if(wallEl){var wcs=getComputedStyle(wallEl);var wi=wallEl.querySelector('img')
rep.wall={pos:wcs.position,z:wcs.zIndex,op:wcs.opacity,disp:wcs.display,vis:wcs.visibility,rect:rectOf(wallEl),
img:wi?{nw:wi.naturalWidth,nh:wi.naturalHeight,complete:wi.complete,src:String(wi.currentSrc||wi.src).slice(0,110)}:null}}
var nodes=document.querySelectorAll('body, body *'),paint=[]
var SKIP={IMG:1,SVG:1,VIDEO:1,CANVAS:1,INPUT:1,TEXTAREA:1,BUTTON:1,SELECT:1,CODE:1,PRE:1,AUDIO:1}
for(var i=0;i<nodes.length&&i<20000;i++){
var el=nodes[i]
if(el===wallEl||SKIP[el.tagName])continue
var cn=String(el.className||'')
if(cn.indexOf('dsh-chibi-decor')>=0||cn.indexOf('dsh-wall')>=0)continue
var r=el.getBoundingClientRect(),area=r.width*r.height
if(area<vw*vh*0.12)continue
var cs=getComputedStyle(el),a=alphaOf(cs.backgroundColor)
rep.cands.push({tag:el.tagName,id:String(el.id||''),cls:cn.slice(0,120),bg:cs.backgroundColor,w:Math.round(r.width),h:Math.round(r.height),pct:Math.round(area/(vw*vh)*100),pos:cs.position,z:cs.zIndex,a:a})
if(a>=0.9){
var isCol=false
try{isCol=!!(el.matches&&el.matches(COLUMNS_ANY))}catch(e){}
if(!isCol)paint.push(el)}}
var pts=[[0.5,0.5],[0.22,0.3],[0.78,0.7]]
for(var p=0;p<pts.length;p++){try{
var es=document.elementsFromPoint(Math.round(vw*pts[p][0]),Math.round(vh*pts[p][1])),nm=[]
for(var q=0;q<es.length&&q<12;q++){var e2=es[q],c2=getComputedStyle(e2)
nm.push(e2.tagName+(String(e2.className||'')?'.'+String(e2.className).split(' ')[0]:'')+'('+c2.backgroundColor+')')}
rep.stack.push({at:pts[p].join('/'),top:nm})}catch(e){}}
if(curCfg.wall&&curCfg.wall.enabled){
rep.cols={}
applyTints(rep)
for(var k=0;k<paint.length;k++){var e3=paint[k]
try{e3.style.setProperty('background-color','transparent','important')
rep.painted++}catch(e){}}}
return rep}
function reportNow(tag){try{if(!curCfg.wall||!curCfg.wall.enabled)return
var rep=fixLayers();rep.tag=tag;rep.at=Date.now()
var body=JSON.stringify(rep),base=decorBase()
if(base!==''){try{if(navigator.sendBeacon)navigator.sendBeacon(base+'/dsh-chibi/diag',body)
else fetch(base+'/dsh-chibi/diag',{method:'POST',body:body,headers:{'Content-Type':'text/plain'}})}catch(e){}}
try{localStorage.setItem('dsh-chibi-decor:diag',body)}catch(e){}
try{document.documentElement.setAttribute('data-dsh-chibi-diag',String(tag))}catch(e){}}catch(e){}}

window.__dshDecorAPI={apply:function(cfg){curCfg=cfg;applyAll()}}

var mo=new MutationObserver(function(){applyAll()})
mo.observe(document.body,{attributes:true,attributeFilter:['data-ds-dark-theme']})
applyAll()
ensureCss()
setTimeout(function(){reportNow('t1')},1200)
setTimeout(function(){reportNow('t2')},3600)
setTimeout(function(){reportNow('t3')},7000)
try{window.addEventListener('resize',function(){setTimeout(function(){reportNow('rz')},400)})}catch(e){}
})()
`
}

function injectDecor(html, cfg) {
  const style = '<style id="dsh-chibi-decor">' + DECOR_CSS + '</style>'
  const script = '<script>' + buildJs(cfg, DECOR_CSS) + '</script>'
  let out = html
  const headEnd = /<\/head>/i.exec(out)
  if (headEnd !== null) out = out.slice(0, headEnd.index) + style + out.slice(headEnd.index)
  else out = style + out
  const bodyEnd = /<\/body>/i.exec(out)
  if (bodyEnd !== null) out = out.slice(0, bodyEnd.index) + script + out.slice(bodyEnd.index)
  return out
}

function sectionOf(cfg) {
  return {
    side: { tint: cfg.sidebarTint },
    content: { tint: cfg.contentTint },
    dock: { tint: cfg.dockTint },
    wall: {
      enabled: cfg.wallEnabled, path: cfg.wallPath, mode: cfg.wallMode, position: cfg.wallPosition,
      opacityLight: cfg.wallOpacityLight, opacityDark: cfg.wallOpacityDark,
    },
    girl: {
      enabled: cfg.girlEnabled, path: cfg.girlPath, size: cfg.girlSize,
      opacityLight: cfg.girlOpacityLight, opacityDark: cfg.girlOpacityDark,
    },
  }
}

// ── 2026-10-24 路由栅栏（PLAN.md 0.2）────────────────────────────────
// 此前两条路由（/dsh-chibi/img、/dsh-chibi/diag）零认证：不看 Host、不看 Origin。
// /diag 会对未认证请求同步 appendFileSync 落盘（任意本机进程/网页可灌盘），
// /img 会按 config 的绝对路径读文件回图。这里补最小的两道：Host 必须是回环，Origin（若有）必须同源。
// 回滚：用 index.js.bak-20261024-security 覆盖本文件。

export function apply(ctx, config) {
  // 2026-10-25：栅栏改用共享件（原本是本文件内一份手写实现）。
  // 共享件是四道闸：Host 解析 → 回环名 → Origin 同源 → 宿主 connection.requestRejection。
  const guard = createGuard(ctx, { getConnection: attachConnection(ctx) })
  ctx.inject(['settings'], (settingsCtx) => {
    const settings = settingsCtx.settings
    // dsh ≥ 0.1.7 移除了 register：用户值改由上面的 Config（profile patch）承载，
    // 表单由配置服务从 Config 的 volatile 字段生成，这里不再注册命名空间。
    if (typeof settings.register === 'function') settings.register(NS, Config)
  })
  ctx.inject(['webServer'], (httpCtx) => {
    httpCtx.effect(() => httpCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-chibi/img',
      handler: async (req, res) => {
        if (guard(req, res)) return
        try {
          const url = new URL(req.url, 'http://x')
          const kind = url.searchParams.get('k') === 'girl' ? 'girl' : 'wall'
          const cfg = getCfg(httpCtx, config)
          const raw = kind === 'girl' ? cfg.girlPath : cfg.wallPath
          const { bytes, type } = await resolveImage(kind, raw)
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': String(bytes.length) })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('image unavailable: ' + String((err && err.message) || err).slice(0, 160))
        }
      },
    }), 'dsh-chibi-decor: img route')

    // 2026-09-30：桌面版壁纸遮挡诊断回传口（渲染器 sendBeacon → 落盘 jsonl）
    httpCtx.effect(() => httpCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-chibi/diag',
      handler: async (req, res) => {
        if (guard(req, res)) return
        try {
          let payload = ''
          const url = new URL(req.url, 'http://x')
          const q = url.searchParams.get('d')
          if (q !== null) {
            payload = q
          } else {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            payload = Buffer.concat(chunks).toString('utf8')
          }
          fs.appendFileSync(DIAG_FILE, JSON.stringify({ at: new Date().toISOString(), ua: String(req.headers['user-agent'] || ''), payload: payload.slice(0, 20000) }) + '\n')
          res.writeHead(204, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end()
        } catch (err) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('diag error: ' + String((err && err.message) || err).slice(0, 160))
        }
      },
    }), 'dsh-chibi-decor: diag route')

    // 2026-09-30：改走结构化注入行（webserver/index-inject）。
    // 桌面版（dsh-desktop-host/lib/index.js 只调 collectIndexInjections()）会丢弃 tapIndex
    // 那一路 —— 原先用 tapIndex 时壁纸与立绘在桌面版完全不注入；结构化行两端都支持。
    httpCtx.effect(() => {
      const inject = (table) => {
        try {
          const cfg = sectionOf(getCfg(httpCtx, config))
          table.push({ kind: 'style', text: DECOR_CSS })
          table.push({ kind: 'script', text: buildJs(cfg, DECOR_CSS), placement: 'body' })
        } catch (err) {
          // 沿用旧 tapIndex 版的纪律：取值失败绝不能让索引请求整体崩掉
          if (httpCtx.logger && typeof httpCtx.logger.warn === 'function') httpCtx.logger.warn('dsh-chibi-decor: decor inject failed', err)
        }
      }
      return httpCtx.on('webserver/index-inject', inject)
    }, 'dsh-chibi-decor: decor inject')
  })
}
