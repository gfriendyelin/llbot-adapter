export class EventQueue {
  constructor({ maxQueue = 500, maxAgeMs = 30000, concurrency = 4 } = {}, handler, logger = console) {
    this.config = { maxQueue, maxAgeMs, concurrency }
    this.handler = handler
    this.logger = logger
    this.items = []
    this.active = new Set()
    this.running = new Set()
    this.paused = true
  }
  push(key, value) {
    if (this.items.length + this.running.size >= this.config.maxQueue) {
      this.logger.warn?.('事件队列已满，忽略新事件')
      return false
    }
    this.items.push({ key, value, time: Date.now() })
    this.drain()
    return true
  }
  resume() { this.paused = false; this.drain() }
  // 事务暂存只暂停消费并保留已有项目；断线/停止时默认清空，避免
  // 把旧连接事件带到下一代会话。
  pause(clear = true) { this.paused = true; if (clear) this.items.length = 0 }
  drain() {
    if (this.paused) return
    this.items = this.items.filter(item => Date.now() - item.time <= this.config.maxAgeMs)
    while (this.running.size < this.config.concurrency) {
      const index = this.items.findIndex(item => !this.active.has(item.key))
      if (index === -1) return
      const item = this.items.splice(index, 1)[0]
      this.active.add(item.key)
      const task = Promise.resolve().then(() => this.handler(item.value)).catch(error => {
        this.logger.error?.(`事件处理失败：${error.code || error.name || 'ERROR'}`)
      }).finally(() => { this.active.delete(item.key); this.running.delete(task); this.drain() })
      this.running.add(task)
    }
  }
  async idle() { while (this.running.size) await Promise.all([...this.running]) }
}
