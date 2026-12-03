// dsh-voice-read client —— 在助手消息的操作栏里加一个「朗读」按钮。
// 官方 web-shell closure-factory 形态：React 通过 require('react') 取得，纯 JS、无 import 语句。
window.__ModuleLoader__.load({
  id: 'dsh-voice-read',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')

    function VoiceReadButton(props) {
      const messageId = props && props.messageId
      const [state, setState] = React.useState('idle')
      const onClick = React.useCallback(() => {
        if (!messageId || state === 'loading') return
        setState('loading')
        fetch('/voice-read/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messageId: messageId }),
        })
          .then((r) => r.json())
          .then((j) => setState(j && j.ok ? 'playing' : 'error'))
          .catch(() => setState('error'))
      }, [messageId, state])

      const label = state === 'playing' ? '朗读中' : state === 'loading' ? '合成中' : state === 'error' ? '朗读失败' : '朗读'
      return React.createElement('button', {
        type: 'button',
        title: '朗读这条回复',
        'aria-label': '朗读这条回复',
        onClick: onClick,
        style: {
          background: 'transparent', border: 'none', cursor: 'pointer',
          fontSize: '12px', lineHeight: '20px', padding: '0 6px',
          color: state === 'error' ? '#e06c75' : 'inherit', opacity: state === 'idle' ? 0.7 : 1,
        },
      }, label)
    }

    exports.inject = ['slots']

    exports.apply = function (ctx) {
      ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
        name: 'conversation.chat.assistant-actions',
        id: 'voice-read',
        order: 30,
      }, VoiceReadButton))
    }

    return module.exports
  },
})
