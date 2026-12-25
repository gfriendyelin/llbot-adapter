import { OneBotClient } from './onebot/client.js'
import { LLBot } from './compat/bot.js'
import { refreshSession } from './compat/web-session.js'
import { MiaoBridge } from './host/miao.js'
import { EventQueue } from './events/queue.js'
import { normalizeMessage } from './events/normalize.js'
import { normalizeSocial, socialKey } from './events/social.js'
import { fault, qqId } from './util.js'

const duringLogin = new Set(['get_friend_list', 'get_group_list'])
const diagnostics = new Set(['get_login_info', 'get_status', 'get_version_info', 'can_send_image', 'can_send_record'])

export class LLBotAdapter {
  constructor({ config, root, loader, hostReady = Promise.resolve(true), logger = console, client, bridge, mayDispatch=()=>true }) {
    this.config = config
    this.mayDispatch=mayDispatch
    this.logger = logger
    this.client = client || new OneBotClient(config.connection, { logger, expectedSelfId: config.account.expectedSelfId })
    // 重连期间上次注册的 Bot 仍被定时任务持有。新连接核对账号前，
    // 只允许适配器自身查询登录信息，所有业务调用立即失败，不排队重放。
    this.metrics = { calls:0, errors:0, totalMs:0, lastMs:0, disconnects:0, filtered:0, lastError:null }
    const adapter = this
    this.verified = false
    this.bot = new LLBot({
      get connected() { return adapter.verified && adapter.client.connected },
      get session() { return adapter.generation },
      async call(action, params) {
        if (!this.connected) return Promise.reject(fault('ACCOUNT_NOT_READY', '尚未确认当前连接的账号', { action }))
        if (!adapter.mayDispatch(adapter) && !duringLogin.has(action) && !diagnostics.has(action))
          throw fault('ACCOUNT_NOT_READY','变更尚未提交，暂不接受业务调用',{action})
        const internal = duringLogin.has(action) || diagnostics.has(action)
        if (!internal) {
          // 单账号和多账号使用同一状态门：初始化、提交等待和离线期间不接受业务写入。
          if (adapter.state !== 'ready')
            return Promise.reject(fault('ACCOUNT_NOT_READY', '目标账号尚未就绪', { action }))
          if (adapter.offline || !adapter.bot.isOnline())
            return Promise.reject(fault('ACCOUNT_OFFLINE', '目标账号离线，未切换到其他账号', { action }))
        }
        const started=Date.now(), m=adapter.metrics
        m.calls++
        try {return await adapter.client.call(action, params)}
        catch(error) {
          m.errors++
          m.lastError=error.code || 'API_ERROR'
          throw error
        } finally {
          m.lastMs=Date.now()-started
          m.totalMs+=m.lastMs
          if (config.logging?.debug && typeof action==='string' && /^[a-z_]{1,64}$/.test(action))
            logger.debug?.('账号 '+adapter.bot.uin+' · '+action+' · '+m.lastMs+' ms')
        }
      }
    }, { config, logger })
    this.ownsBridge = !bridge
    this.bridge = bridge || new MiaoBridge(root, loader, { logger, defaultBot: config.compatibility.defaultBot,
      hostTaskLimit: config.events?.hostTaskLimit ?? 32,
      hostTaskQueueLimit: config.events?.hostTaskQueueLimit ?? config.events?.maxQueue ?? 500 })
    this.hostReady = hostReady
    this.state = 'stopped'
    this.generation = 0
    this.pendingAttach = false
    this.pendingSystemOnline = null
    this.seen = new Map()
    this.queue = new EventQueue(config.events, async ({ packet, generation }) => {
      if (generation !== this.generation || this.state !== 'ready') return
      const event = ['message', 'message_sent'].includes(packet.post_type)
        ? await normalizeMessage(packet, this.bot, config.compatibility)
        : normalizeSocial(packet, this.bot, config.events)
      if (event && generation === this.generation && this.state === 'ready') await this.bridge.dispatch(event)
    }, logger)
    this.client.on('listening', ({ address, port }) => {
      this.state = 'listening'
      this.logger.info?.(`反向 WS 监听 ${address}:${port}${config.connection.reverse.path}，等待 LLBot`)
    })
    this.client.on('listenError', error => {
      this.logger.error?.(`反向 WS 监听失败：${error.code || 'LISTEN_ERROR'}`)
      void this.stop()
    })
    this.client.on('open', () => {
      this.verified = false
      const generation = ++this.generation
      this.state = 'initializing'
      this.initialize(generation).catch(error => {
        if (generation !== this.generation || this.state === 'stopped') return
        this.logger.error?.(`账号初始化失败：${error.code || error.name || 'ERROR'}`)
        if (this.client.reverse && error.code === 'ACCOUNT_MISMATCH') this.client.socket?.terminate()
        else if (['ACCOUNT_MISMATCH', 'ACCOUNT_CHANGED', 'ADAPTER_CONFLICT', 'UNSUPPORTED_HOST'].includes(error.code)) void this.stop()
        else this.client.socket?.terminate()
      })
    })
    this.client.on('close', () => {
      clearInterval(this.webTimer)
      this.webTimer=undefined
      clearInterval(this.refreshTimer)
      if (!this.disposed) {
        this.metrics.disconnects++
        this.logger.warn?.('账号 '+(this.bot.uin??'未知')+' 连接中断，第 '+this.metrics.disconnects+' 次')
      }
      this.verified = false
      this.generation++
      this.bot.setOnline(false)
      this.bot.gml.clear()
      this.bot.memberCache.clear()
      this.bot.memberUpdated.clear()
      this.bot.requests.pending.clear()
      this.bot.readMarkers.clear()
      this.bot.messages.clear()
      this.seen.clear()
      this.queue.pause()
      if (this.state !== 'stopped') this.state = this.client.reverse ? 'listening' : 'reconnecting'
    })
    this.client.on('giveUp', ({ attempts, limit }) => {
      this.logger.error?.(`账号 ${this.bot.uin??'未知'} 重连${limit?` ${attempts} 次`:''}后仍失败，已停止自动重连；请检查 LLBot 后使用 #LLBot重连`)
      this.bot.setOnline(false)
      this.queue.pause()
      if (this.state !== 'stopped') this.state = 'failed'
    })
    this.client.on('event', packet => this.receive(packet))
    this.bot.llbot.status = () => this.status()
  }

  start() { if (this.state === 'stopped' && !this.disposed) { this.state = 'connecting'; this.client.start() } }

  // 参照 NapCat 适配器：上线发 system.online，离线发 system.offline(.kickoff)。
  emitSystem(notice_type, sub_type, raw) {
    if (this.state === 'stopped' || this.disposed || !this.bot.uin) return
    // 候选连接和事务暂存期间不得把系统事件广播到宿主；提交后由
    // activate() 按真实在线状态补发一次，避免保存失败时产生幽灵上线。
    if (this.state !== 'ready' || !this.mayDispatch(this)) {
      this.pendingSystemOnline = notice_type === 'online'
      return
    }
    this.pendingSystemOnline = null
    const event = {
      post_type: 'system', notice_type, self_id: this.bot.uin, bot: this.bot,
      adapter: 'LLBot', time: raw?.time ?? Math.floor(Date.now() / 1000), raw_event: raw
    }
    if (sub_type) event.sub_type = sub_type
    this.bridge.dispatchSystem(event)
  }

  async initialize(generation) {
    const login = (await this.client.call('get_login_info')).data
    if (generation !== this.generation || this.state === 'stopped') return
    if (!login || !login.user_id) throw fault('INVALID_RESPONSE', 'get_login_info 未返回有效账号')
    const uin = qqId(login.user_id)
    const expected = this.config.account.expectedSelfId
    if (expected != null && qqId(expected) !== uin) throw fault('ACCOUNT_MISMATCH', 'LLBot 实际账号与 expectedSelfId 不符')
    if (this.bot.uin && this.bot.uin !== uin) throw fault('ACCOUNT_CHANGED', '重连后账号发生变化')
    this.verified = true
    const version = await this.client.call('get_version_info').then(response => response.data || {}).catch(() => ({}))
    if (generation !== this.generation || this.state === 'stopped') return
    await this.bot.initialize(login, version)
    if (generation !== this.generation || this.state === 'stopped') return
    if (this.mayDispatch(this)) this.bridge.attach(this.bot)
    else this.pendingAttach = true
    const status = await this.client.call('get_status').then(response => response.data).catch(() => null)
    if (generation !== this.generation || this.state === 'stopped') return
    this.offline = status?.online===false
    if(this.offline) this.logger.warn?.('账号 '+this.bot.uin+' 已连接但 QQ 离线')
    if (status && typeof status.online === 'boolean') this.bot.setOnline(status.online)
    if (!await this.hostReady || generation !== this.generation || this.state === 'stopped') return
    this.state = 'ready'
    if(this.mayDispatch(this) && this.bot.isOnline()) {
      if(this.config.compatibility?.webSessionDomains?.length) await this.startWebSession()
      if(generation!==this.generation||this.state!=='ready') return
      this.queue.resume()
    }
    this.scheduleRefresh()
    this.logger.info?.(`已就绪：${this.bot.uin}，好友 ${this.bot.fl.size}，群 ${this.bot.gl.size}`)
    if (this.bot.isOnline()) {
      if (this.mayDispatch(this)) this.emitSystem('online')
      else this.pendingSystemOnline = true
    } else {
      this.pendingSystemOnline = false
    }
    this.client.markStable?.()
  }

  // 热更新候选连接在提交前保持脱钩；磁盘提交成功后才挂载到 Miao。
  activate() {
    if (this.state === 'stopped' || this.disposed) return false
    const pending = this.pendingAttach
    if (pending) {
      this.bridge.attach(this.bot)
      this.pendingAttach = false
    }
    if (!this.mayDispatch(this) || this.state !== 'ready') return true
    if (this.bot.isOnline()) {
      void this.startWebSession()
      this.queue.resume()
      if (pending || this.pendingSystemOnline === true) this.emitSystem('online')
    } else {
      this.queue.pause()
      this.pendingSystemOnline = false
    }
    return true
  }

  async startWebSession() {
    if(!this.config.compatibility?.webSessionDomains?.length||this.webTimer||
      this.state!=='ready'||!this.verified||!this.bot.isOnline()||!this.mayDispatch(this)) return
    const renew=async()=>{
      if(this.state!=='ready'||!this.verified||!this.mayDispatch(this)||!this.bot.isOnline()) return
      if(!await refreshSession(this.bot) && this.verified) this.logger.warn?.('网页会话不可用，其他机器人功能继续运行')
    }
    this.webTimer=setInterval(renew,240000)
    this.webTimer.unref?.()
    await renew()
  }

  receive(packet) {
    if (this.state === 'stopped') return
    if (packet.post_type === 'meta_event') {
      if (this.verified && this.bot.uin && Number(packet.self_id) === this.bot.uin && packet.status && typeof packet.status.online === 'boolean') {
        const wasOffline = this.offline
        if (!packet.status.online && !wasOffline) this.logger.warn?.('账号 '+this.bot.uin+' 心跳报告离线')
        if (packet.status.online && wasOffline) this.logger.info?.('账号 '+this.bot.uin+' 已恢复上线')
        this.offline = !packet.status.online
        this.bot.setOnline(packet.status.online)
        if(!packet.status.online) {
          clearInterval(this.webTimer)
          this.webTimer=undefined
          this.seen.clear()
          this.queue.pause()
          if(!wasOffline) this.emitSystem('offline','heartbeat',packet)
        } else {
          void this.startWebSession()
          if (this.state === 'ready') this.queue.resume()
          if(wasOffline) this.emitSystem('online',undefined,packet)
        }
      }
      return
    }
    // LLBot 主动推送的掉线通知，独立于心跳，避免与 meta_event 重复。
    if (packet.post_type === 'notice' && packet.notice_type === 'bot_offline') {
      if (this.bot.uin && Number(packet.self_id) !== this.bot.uin) return
      const wasOffline = this.offline
      this.offline = true
      this.bot.setOnline(false)
      this.seen.clear()
      this.queue.pause()
      clearInterval(this.webTimer)
      this.webTimer = undefined
      this.logger.error?.('账号 '+(this.bot.uin??'未知')+' 已被强制下线')
      if(!wasOffline) this.emitSystem('offline','kickoff',packet)
      return
    }
    // 候选连接只做登录/状态探测，不把普通业务事件塞进队列；旧连接
    // 则由 Runtime 暂停消费并保留事件，提交成功后继续处理。
    if (!this.mayDispatch(this) && this._fullCandidate) return
    const expected = this.bot.uin || this.config.account.expectedSelfId
    if (expected && Number(packet.self_id) !== Number(expected)) return
    const message = ['message', 'message_sent'].includes(packet.post_type)
    let key
    if (message) {
      if (this.accepts && !this.accepts(packet)) { this.metrics.filtered++; return }
      if (!this.config.compatibility.allowSelfTrigger && this.bridge.managedIds?.has(Number(packet.user_id))) return
      if (!this.config.compatibility.allowSelfTrigger && (packet.post_type === 'message_sent' || Number(packet.user_id) === Number(packet.self_id))) return
      if (packet.message_id == null || !['group', 'private'].includes(packet.message_type)) return
      key = [packet.self_id, packet.message_type, packet.group_id ?? packet.user_id, packet.message_id].join(':')
    } else {
      key = socialKey(packet, this.config.events)
      if (key === undefined) return
    }
    const now = Date.now()
    if (key != null && now - (this.seen.get(key) || 0) < 60000) return
    const tempGroup = packet.message_type === 'private' && packet.sub_type === 'group'
      ? packet.group_id ?? packet.sender?.group_id : undefined
    const chat = tempGroup != null ? 'temp:' + tempGroup + ':' + packet.user_id
      : packet.group_id && packet.message_type !== 'private' ? 'group:' + packet.group_id : 'private:' + packet.user_id
    if (!this.queue.push(chat, { packet, generation: this.generation }) || key == null) return
    this.seen.delete(key)
    this.seen.set(key, now)
    while (this.seen.size > (this.config.cache.messageLimit ?? 2000)) this.seen.delete(this.seen.keys().next().value)
    if (Number(packet.self_id) === this.bot.uin && packet.post_type === 'message') {
      this.offline = false
      this.bot.setOnline(true)
      void this.startWebSession()
    }
  }

  scheduleRefresh() {
    clearInterval(this.refreshTimer)
    const seconds=this.config.cache?.refreshSeconds
    if(!seconds) return
    this.refreshTimer=setInterval(()=>void this.refresh(),seconds*1000)
    this.refreshTimer.unref()
  }

  async refresh() {
    if (this.refreshing || this.state!=='ready' || !this.bot.isOnline()) return false
    this.refreshing=true
    try {
      const result=await Promise.allSettled([this.bot.reloadFriendList(),this.bot.reloadGroupList()])
      if(result.some(r=>r.status==='rejected')) {
        this.logger.warn?.('账号 '+this.bot.uin+' 部分联系人刷新失败，保留旧缓存')
        return false
      }
      return true
    } finally {this.refreshing=false}
  }

  reconnect() {
    if (this.disposed) throw fault('ACCOUNT_NOT_READY','适配器已停止')
    if (!this.client.connected) {
      // 重连次数用尽或自动重连关闭后，手动重试会清零计数重新连接。
      if (this.state === 'failed' || this.state === 'reconnecting') { this.client.retryNow(); return true }
      throw fault('ACCOUNT_NOT_READY','连接尚未就绪')
    }
    this.verified=false
    this.client.socket.terminate()
    return true
  }

  status() {
    const {calls,totalMs,...other}=this.metrics
    const metrics={...other,calls,errorRate:calls?Math.round(other.errors*10000/calls)/100:0,averageMs:calls?Math.round(totalMs/calls):0,
      sent:this.bot.stat.sent_msg_cnt,received:this.bot.stat.recv_msg_cnt}
    return { metrics,state: this.state, mode: this.config.connection.mode, connected: this.client.connected, online: this.bot.isOnline(), uin: this.bot.uin, friends: this.bot.fl.size, groups: this.bot.gl.size, queued: this.queue.items.length, pending: this.client.pending?.size ?? 0 }
  }

  stop() {
    return this.stopping ??= this.shutdown()
  }

  async shutdown() {
    clearInterval(this.webTimer)
    this.webTimer=undefined
    clearInterval(this.refreshTimer)
    this.verified = false
    this.state = 'stopped'
    this.disposed = true
    this.generation++
    this.bot.setOnline(false)
    this.queue.pause()
    await this.client.stop()
    await this.queue.idle()
    if (this.ownsBridge) this.bridge.stop()
    else this.bridge.detach(this.bot)
  }
}
