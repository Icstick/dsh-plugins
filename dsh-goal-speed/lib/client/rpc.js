/** Resolve the host origin the same-origin plugin endpoints live under. */
export function hostBase({ location = globalThis.location } = {}) {
  const origin = location && location.origin
  return origin !== undefined && origin !== 'null' && origin !== '' ? origin : 'http://dsh.internal'
}

/** Browser-side bridge for the host's same-origin JSON RPC endpoint. */
export function createRpc({ translate, location = globalThis.location, fetchImpl = globalThis.fetch }) {
  return function rpc(action, args) {
    // 2026-10-25：原来打的是 /api/dsh-soup（soup 时代的旧路由），本包宿主只注册了 /api/goal-speed，
    // 于是每次调用都 404 —— 流速徽标拿不到数据，控制台还被刷屏（一次会话 457 条）。
    // 宿主只认 x-goal-speed 头，两个键一起改。
    return fetchImpl(new URL('/api/goal-speed', hostBase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goal-speed': '1' },
      body: JSON.stringify({ action, args: args || {} }),
    }).then((response) => response.json().catch(() => ({ ok: false, error: translate('explorer.hostBadResponse') })))
      .catch((error) => ({ ok: false, error: translate('explorer.hostUnreachable', { reason: String(error?.message || error) }) }))
  }
}

if (typeof window !== 'undefined') window.__DSH_SOUP_RPC__ = { createRpc }
