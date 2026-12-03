// 朗读队列：带 epoch 的串行播放器。
//
// 为什么要 epoch：TTS 是「慢消费者」——一句话读完要几秒，而新消息随时会来。
// 没有 epoch 的话，打断只能靠队列里剩下的条目慢慢播完，或者粗暴清空却不知道
// 「当前正在播的那句算不算上一轮」。epoch 把「这一轮」实体化：push 时记录代数，
// 播之前比对代数，不等就丢——打断是 O(1)，且不会误杀同一轮后面的句子。
//
// 对齐 voice-mode 的 TtsQueue 语义（ADR 里那条：epoch 打断 + 连续失败计数），
// 但这里只做单向播放，不碰麦克风与回声门控。

export class SpeechQueue {
  constructor({ speak, maxFailures = 3, onError } = {}) {
    if (typeof speak !== 'function') throw new Error('SpeechQueue 需要 speak(text) 函数')
    this.speak = speak
    this.maxFailures = maxFailures
    this.onError = onError || (() => {})
    this.epoch = 0
    this.items = []
    this.running = false
    this.failures = 0
    this.spoken = 0
    this.dropped = 0
  }

  /** 新的一轮：作废所有未播条目（正在播的那句由 speak 侧的 cancel 负责）。 */
  bump() {
    this.epoch += 1
    this.dropped += this.items.length
    this.items.length = 0
    return this.epoch
  }

  push(text) {
    const t = String(text || '').trim()
    if (!t) return
    this.items.push({ text: t, epoch: this.epoch })
    if (!this.running) void this.#drain()
  }

  async #drain() {
    this.running = true
    try {
      while (this.items.length) {
        const item = this.items.shift()
        if (item.epoch !== this.epoch) { this.dropped += 1; continue }
        try {
          await this.speak(item.text)
          if (item.epoch === this.epoch) this.spoken += 1
          this.failures = 0
        } catch (err) {
          this.failures += 1
          this.onError(err, item.text)
          if (this.failures >= this.maxFailures) {
            // 连续失败说明 TTS 后端坏了，别再逐句重试烧 CPU
            this.dropped += this.items.length
            this.items.length = 0
            this.failures = 0
          }
        }
      }
    } finally {
      this.running = false
    }
  }

  stats() {
    return { epoch: this.epoch, queued: this.items.length, spoken: this.spoken, dropped: this.dropped, running: this.running }
  }
}
