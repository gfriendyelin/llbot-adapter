import { EventEmitter } from 'node:events'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import WebSocket, { WebSocketServer } from 'ws'
import { fault } from '../util.js'

export class OneBotClient extends EventEmitter {
  constructor(connection, { logger = console, WebSocketClass = WebSocket, expectedSelfId, reconnect = true } = {}) {
    super()
    this.config = connection
    this.logger = logger
    this.WebSocket = WebSocketClass
    this.reverse = connection.mode === 'reverse-ws'
    this.expectedSelfId = expectedSelfId
    this.reconnect = reconnect
    this.pending = new Map()
    this.state = 'stopped'
    this.socket = null
    this.retry = 0
    this.on('error', error => this.logger.warn?.(`连接异常：${error.code || 'WS_ERROR'}`))
  }

  get connected() { return this.socket?.readyState === this.WebSocket.OPEN }

  start() {
    if (this.state !== 'stopped') return
    if (this.reverse) return this.listen()
    this.state = 'connecting'
    this.retry = 0
    this.connect()
  }

  // 手动重试：清零计数并重新连接，用于重连次数用尽之后。
  retryNow() {
    if (this.state === 'stopped') return
    clearTimeout(this.retryTimer)
    this.retry = 0
    if (this.reverse) { if (this.state !== 'listening') this.listen() ; return }
    this.connect()
  }

  // 只有适配器完成账号核验和初始化后才算稳定连接，避免 open 后立刻失败时清零重试次数。
  markStable() { this.retry = 0 }

  listen() {
    if (!this.config.token?.trim() || !this.expectedSelfId) throw fault('INVALID_CONFIG', '反向连接缺少鉴权或账号')
    const { host, port, path } = this.config.reverse
    const expected = Buffer.from('Bearer ' + this.config.token)
    this.state = 'listening'
    const server = this.server = new WebSocketServer({
      host, port, maxPayload: this.config.maxPayloadBytes, perMessageDeflate: false,
      verifyClient: ({ req }) => {
        const reject = code => { this.emit('refused', code); return false }
        if (this.state !== 'listening' || this.socket || req.headers.origin) return false
        if (req.url !== path) return reject('WS_PATH')
        const auth = Buffer.from(req.headers.authorization || '')
        if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reject('WS_AUTH')
        const role = req.headers['x-client-role'], id = req.headers['x-self-id']
        if (role != null && role.toLowerCase() !== 'universal') return reject('WS_ROLE')
        return id == null || id === String(this.expectedSelfId) || reject('ACCOUNT_MISMATCH')
      }
    })
    server.on('error', error => {
      if (this.state !== 'stopped') this.emit('listenError', error)
    })
    server.on('listening', () => {
      if (this.state !== 'stopped') this.emit('listening', server.address())
    })
    server.on('connection', ws => {
      if (this.state !== 'listening' || this.socket) return ws.terminate()
      this.bindSocket(ws)
    })
  }

  connect() {
    if (this.state === 'stopped') return
    let ws
    try {
      ws = new this.WebSocket(this.config.url, {
        headers: this.config.token ? { Authorization: `Bearer ${this.config.token}` } : {},
        handshakeTimeout: Math.min(this.config.apiTimeoutMs ?? 30000, 30000),
        maxPayload: this.config.maxPayloadBytes ?? 16777216
      })
    } catch {
      this.emit('error', fault('WS_CONNECT', '无法建立 WebSocket 连接'))
      this.scheduleReconnect()
      return
    }
    this.bindSocket(ws)
  }

  bindSocket(ws) {
    const session = randomUUID()
    this.socket = ws
    this.session = session
    ws.on('error', error => {
      // 仅保留可操作的错误分类，避免输出含地址、响应正文或令牌的底层异常。
      const code = /^Unexpected server response: (401|403)$/.test(error.message) ? 'WS_AUTH'
        : /^Unexpected server response: /.test(error.message) ? 'WS_HANDSHAKE'
        : ['ECONNREFUSED','ENOTFOUND','ETIMEDOUT','EADDRINUSE'].includes(error.code) ? error.code
        : 'WS_ERROR'
      this.emit('error', fault(code, 'WebSocket 连接异常'))
    })
    const opened = () => {
      if (ws !== this.socket || this.state === 'stopped') return ws.terminate()
      this.state = 'connected'
      let awaitingPong = false
      this.pingTimer = setInterval(() => {
        if (awaitingPong) return ws.terminate()
        awaitingPong = true
        if (ws.readyState === this.WebSocket.OPEN) ws.ping()
      }, Math.max(500, Math.floor((this.config.heartbeatTimeoutMs ?? 90000) / 2)))
      ws.on('pong', () => { awaitingPong = false })
      this.emit('open', session)
    }
    ws.on('message', buffer => {
      if (ws !== this.socket || this.state === 'stopped') return
      let packet
      try { packet = JSON.parse(buffer.toString()) } catch {
        this.emit('error', fault('INVALID_PACKET', '收到非 JSON 数据包'))
        return
      }
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return
      if (packet.post_type) return this.emit('event', packet)
      if (!Object.hasOwn(packet, 'echo')) return
      const task = this.pending.get(String(packet.echo))
      if (!task || task.session !== session) return
      this.pending.delete(String(packet.echo))
      clearTimeout(task.timer)
      if (packet.status === 'async' || packet.retcode === 1) {
        task.reject(fault('ASYNC_ACCEPTED', '请求仅被异步受理，尚无完成结果', { action: task.action, retcode: packet.retcode }))
      } else if (packet.status === 'ok' && packet.retcode === 0) {
        task.resolve(packet)
      } else {
        // 远端 wording 可能包含 Cookie、文件路径和消息内容，不直接写入日志。
        task.reject(fault('API_ERROR', `OneBot API ${task.action} 失败（${packet.retcode ?? 'unknown'}）`, { action: task.action, retcode: packet.retcode }))
      }
    })
    ws.on('close', code => {
      if (ws !== this.socket) return
      clearInterval(this.pingTimer)
      this.socket = null
      this.rejectPending(fault('DISCONNECTED', 'OneBot 连接已断开'))
      if (this.reverse && this.state !== 'stopped') this.state = 'listening'
      this.emit('close', code)
       if (!this.reverse && this.state !== 'stopped') this.scheduleReconnect(code)
    })
    if (this.reverse) opened()
    else ws.once('open', opened)
  }

  scheduleReconnect(closeCode) {
    if (!this.reconnect || this.state === 'stopped') return
    const retry = this.config.reconnect || {}
    // 关闭自动重连，或超过重连次数后停止，避免协议端长期离线时无限重试。
    // maxAttempts 为 0 表示不限次数。
    const limit = retry.maxAttempts ?? 10
    // OneBot 常用 1008 表示鉴权/策略失败，继续自动重连只会反复发送同一凭据。
    if (closeCode === 1008 || retry.enable === false || (limit > 0 && this.retry >= limit)) {
      this.state = 'failed'
      clearTimeout(this.retryTimer)
      const detail = { attempts: this.retry, limit: closeCode === 1008 ? 0 : retry.enable === false ? 0 : limit }
      if (closeCode === 1008) detail.reason = 'WS_POLICY'
      this.emit('giveUp', detail)
      return
    }
    this.state = 'reconnecting'
    clearTimeout(this.retryTimer)
    const base = Math.min(retry.maxDelayMs ?? 30000, (retry.initialDelayMs ?? 1000) * 2 ** Math.min(this.retry++, 16))
    this.retryTimer = setTimeout(() => this.connect(), Math.round(base * (0.8 + Math.random() * 0.4)))
  }

  call(action, params = {}) {
    if (!this.connected) return Promise.reject(fault('DISCONNECTED', 'OneBot 未连接', { action }))
    if (typeof action !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(action)) return Promise.reject(fault('INVALID_ACTION', '无效 API 名称'))
    const ws = this.socket
    const session = this.session
    const echo = `${session}:${randomUUID()}`
    return new Promise((resolve, reject) => {
      const fail = error => {
        const task = this.pending.get(echo)
        if (!task) return
        clearTimeout(task.timer)
        this.pending.delete(echo)
        reject(error)
      }
      const timer = setTimeout(() => fail(fault('API_TIMEOUT', `OneBot API ${action} 超时，未自动重试`, { action })), this.config.apiTimeoutMs ?? 30000)
      this.pending.set(echo, { resolve, reject, timer, session, action })
      try {
        const payload = JSON.stringify({ action, params, echo })
        if (Buffer.byteLength(payload) > (this.config.maxPayloadBytes ?? 16777216)) throw fault('PAYLOAD_TOO_LARGE', '消息超过配置的 WS 包大小限制', { action })
        ws.send(payload, error => { if (error) fail(fault('SEND_FAILED', 'WebSocket 发送失败，未自动重试', { action })) })
      } catch (error) { fail(error.code ? error : fault('ENCODE_ERROR', '请求无法编码为 JSON', { action })) }
    })
  }

  rejectPending(error) {
    for (const task of this.pending.values()) {
      clearTimeout(task.timer)
      task.reject(fault(error.code, error.message, { action: task.action }))
    }
    this.pending.clear()
  }

  async stop() {
    this.state = 'stopped'
    clearTimeout(this.retryTimer)
    clearInterval(this.pingTimer)
    this.rejectPending(fault('STOPPED', '适配器已停止'))
    const ws = this.socket
    const server = this.server
    this.server = null
    const closed = server && new Promise(resolve => server.close(() => resolve()))
    if (ws) await new Promise(resolve => {
      const timer = setTimeout(() => { ws.terminate(); resolve() }, 500)
      ws.once('close', () => { clearTimeout(timer); resolve() })
      if (ws.readyState === this.WebSocket.OPEN) ws.close(1000)
      else ws.terminate()
    })
    await closed
  }
}
