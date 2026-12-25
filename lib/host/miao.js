import { botMethods } from '../compat/extensions.js'
import { fault } from '../util.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const fields = ['uin', 'nickname', 'fl', 'gl', 'gml', 'stat', 'version', 'adapter', 'online_status',
  'sl', 'stamp', 'classes', 'tiny_id', 'llbot', 'status', 'sex', 'age', 'bid','dir','cookies','bkn']
const methods = [...Object.keys(botMethods), 'pickGroup', 'pickFriend', 'pickUser', 'pickMember', 'sendGroupMsg', 'sendPrivateMsg', 'getMsg', 'deleteMsg',
  'getGroupMemberInfo', 'getGroupMemberList', 'reloadFriendList', 'reloadGroupList', 'makeForwardMsg', 'isOnline', 'getAvatarUrl',
  'setFriendAddRequest', 'setGroupAddRequest', 'setGroupBan', 'setGroupWholeBan', 'setGroupKick', 'setGroupAdmin',
  'setGroupCard', 'setGroupSpecialTitle', 'setGroupName', 'setGroupLeave', 'sendGroupPoke', 'acquireGfs']
const emitterMethods = ['on', 'once', 'off', 'emit', 'addListener', 'removeListener', 'removeAllListeners', 'listenerCount', 'listeners', 'trap', 'trapOnce', 'offTrap', 'trip', 'tripAsync']

// Miao 的加载器在全部插件 import/init 完成后同步调用 createTask。
// 不等待网络，不提前再调用一次 loader.load()；只观察这一次启动的完成点。
export function loaderBarrier(loader) {
  if (typeof loader?.createTask !== 'function') throw fault('UNSUPPORTED_HOST', '宿主缺少预期的插件加载器 createTask 接口')
  const original = loader.createTask
  let release
  const ready = new Promise(resolve => { release = resolve })
  const restore = () => { if (loader.createTask === wrapped) loader.createTask = original }
  function wrapped(...args) {
    const result = original.apply(this, args)
    restore()
    queueMicrotask(() => release(true))
    return result
  }
  loader.createTask = wrapped
  return { ready, cancel() { restore(); release(false) } }
}

export class MiaoBridge {
  constructor(root, loader, { logger = console, defaultBot = true, globals = globalThis, multi = false,
    hostTaskLimit = 32, hostTaskQueueLimit = 500 } = {}) {
    this.root = root
    this.globals = globals
    this.ownsGlobal = globals.Bot === root
    this.loader = loader
    this.logger = logger
    this.defaultBot = defaultBot
    this.multi = multi
    this.members = new Map()
    this.scopes = new WeakMap()
    this.contextHooks = new WeakSet()
    this.routing = new AsyncLocalStorage()
    this.hostTaskLimit = Math.max(1, Number(hostTaskLimit) || 32)
    this.hostTaskQueueLimit = Math.max(this.hostTaskLimit, Number(hostTaskQueueLimit) || 500)
    this.hostTasks = new Set()
    this.hostActiveByBot = new Map()
    this.hostPending = []
    this.patches = []
    this.tracking = new WeakMap()
    this.originalDeal = loader.deal
    if (typeof this.originalDeal !== 'function') throw fault('UNSUPPORTED_HOST', '宿主缺少插件加载器 deal 接口')
    const bridge = this
    const canStartForBot = bot => {
      const members = Math.max(1, bridge.members.size)
      // 多账号时为每个已挂载账号至少保留一个宿主槽位，避免某个账号
      // 的慢插件长期占满全局并发；单账号仍可使用全部上限。
      const limit = Math.max(1, bridge.hostTaskLimit - Math.max(0, members - 1))
      return (bridge.hostActiveByBot.get(bot) || 0) < limit
    }
    const drainHostTasks = () => {
      while (bridge.hostPending.length && bridge.hostTasks.size < bridge.hostTaskLimit) {
        const index = bridge.hostPending.findIndex(job => canStartForBot(job.bot))
        if (index < 0) return
        const { bot, start } = bridge.hostPending.splice(index, 1)[0]
        start(bot)
      }
    }
    const scheduleHostTask = ({ bot, receiver, name }, event, args) => {
      let resolve
      const task = new Promise(done => { resolve = done })
      const start = () => {
        bridge.hostTasks.add(task)
        bridge.hostActiveByBot.set(bot, (bridge.hostActiveByBot.get(bot) || 0) + 1)
        Promise.resolve().then(() => bridge.routing.run(bot, () =>
          bridge.originalDeal.call(receiver, event, ...args))).catch(error => {
          const code = error?.code || error?.name
          const reason = typeof code === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(code) ? code : 'ERROR'
          bridge.logger.error?.(`宿主处理事件失败 [${/^[a-z_.]{1,64}$/.test(name) ? name : 'event'}]：${reason}`)
        }).finally(() => {
          bridge.hostTasks.delete(task)
          const active = (bridge.hostActiveByBot.get(bot) || 1) - 1
          if (active) bridge.hostActiveByBot.set(bot, active)
          else bridge.hostActiveByBot.delete(bot)
          resolve()
          drainHostTasks()
        })
      }
      if (bridge.hostTasks.size < bridge.hostTaskLimit && canStartForBot(bot)) start()
      else if (bridge.hostPending.length < bridge.hostTaskQueueLimit) bridge.hostPending.push({ bot, start })
      else {
        bridge.logger.warn?.('宿主异步任务队列已满，忽略新事件')
        resolve()
      }
      return task
    }
    // 同一事件可匹配多个监听器。保留账号作用域、去重和异步错误日志。
    this.dealWrapper = function(event, ...args) {
      const tracked = bridge.tracking.get(event)
      if (!tracked) return bridge.originalDeal.call(this, event, ...args)
      if (!tracked.task) tracked.task = scheduleHostTask(tracked, event, args)
      return tracked.task
    }
    loader.deal = this.dealWrapper
  }

  patch(target, key, descriptor) {
    const original = Object.getOwnPropertyDescriptor(target, key)
    const installed = { configurable: true, enumerable: original?.enumerable ?? true, ...descriptor }
    Object.defineProperty(target, key, installed)
    this.patches.push({ target, key, original, installed })
  }

  scope(bot) {
    if (!this.scopes.has(bot)) {
      // 保留原加载器、插件列表和全部过滤逻辑，仅对会话冷却分区。
      const receiver = Object.create(this.loader)
      for (const key of ['msgThrottle','groupGlobalCD','singleCD']) receiver[key] = Object.create(null)
      this.scopes.set(bot,{receiver,prefix:'llbot.'+bot.uin+'.'+randomUUID()+'.'})
    }
    return this.scopes.get(bot)
  }

  observeKeys() {
    const bridge = this
    for (const proto of [this.globals.plugin?.prototype,...(this.loader.priority || []).map(p=>p.class?.prototype)]) {
      if (!proto || this.contextHooks.has(proto)) continue
      this.contextHooks.add(proto)
      if (!Object.hasOwn(proto,'conKey') || typeof proto.conKey!=='function') continue
      const original = proto.conKey
      this.patch(proto,'conKey',{writable:true,value:function(...args){
        const key=original.apply(this,args)
        const scope=bridge.scopes.get(this.e?.bot)
        return scope ? scope.prefix+key : key
      }})
    }
  }

  selected() { return this.routing?.getStore() || this.primary || this.bot }

  attach(bot) {
    if (this.ownsGlobal && this.globals.Bot !== (this.view || this.root)) throw fault('ADAPTER_CONFLICT', '全局 Bot 已被其他适配器接管')
    if (this.members.get(bot.uin)===bot) return
    if (!this.multi && this.bot) throw fault('ADAPTER_CONFLICT', '桥接已经绑定另一个账号')
    if (this.root[bot.uin] && this.root[bot.uin] !== bot) throw fault('ADAPTER_CONFLICT', '同一账号已被其他 Bot 对象占用')
    if (this.installed) {
      this.patch(this.root, String(bot.uin), {value:bot,writable:true})
      this.members.set(bot.uin, bot)
      return
    }
    if (this.defaultBot && this.root.isOnline?.()) throw fault('ADAPTER_CONFLICT', '默认 Bot 已在线；请先开启 skip_login 并移除其他默认账号适配器')
    try {
      this.patch(this.root, String(bot.uin), { value: bot, writable: true })
      if (this.defaultBot) {
        // icqq 0.6.10 把四个 pick 方法及联系人 Map 锁为不可重定义。
        // 在派生对象上定义同名属性，事件仍交给已注册监听器的原实例。
        const locked = [...fields, ...methods].some(key => Object.getOwnPropertyDescriptor(this.root, key)?.configurable === false)
        if (locked && !this.ownsGlobal) throw fault('UNSUPPORTED_HOST', '只读 icqq 对象必须是当前全局 Bot')
        const target = locked ? Object.create(this.root) : this.root
        for (const key of fields) this.patch(target, key, { get: () => this.selected()[key],
          ...(['cookies','bkn','dir'].includes(key)?{enumerable:false}:{}) })
        for (const key of methods) this.patch(target, key, { value: (...args) => this.selected()[key](...args), writable: true })
        if (locked) {
          for (const key of emitterMethods) {
            if (typeof this.root[key] === 'function') this.patch(target, key, { value: this.root[key].bind(this.root), enumerable: false })
          }
          this.patch(this.globals, 'Bot', { value: target, writable: true })
          this.view = target
        }
      }
      this.installed = true
      if (!this.multi) this.bot = bot
      this.members.set(bot.uin,bot)
    } catch (error) { this.restorePatches(); throw error }
  }

  detach(bot) {
    if (this.members.get(bot.uin)!==bot) return
    this.members.delete(bot.uin)
    const index=this.patches.findIndex(p=>p.target===this.root && p.key===String(bot.uin) && p.installed.value===bot)
    if(index<0) return
    const [patch]=this.patches.splice(index,1)
    if(this.root[bot.uin]===bot) {
      if(patch.original) Object.defineProperty(this.root,patch.key,patch.original)
      else delete this.root[patch.key]
    }
  }

  async dispatch(event) {
    // 适配器事件总会带 bot；测试台和部分宿主扩展只提供 self_id，
    // 单账号场景可以安全补齐唯一账号，避免因为缺少派生字段而丢事件。
    const identified = event?.self_id != null ? this.members.get(event.self_id) : undefined
    const bot = identified || (!this.multi && this.bot) || (this.members.size === 1 ? this.members.values().next().value : undefined)
    if(!bot || (event.bot && event.bot!==bot)) return
    if(!event.bot) event.bot=bot
    this.observeKeys()
    // Miao 的 deal 会调用 this.checkGuildMsg 等方法，单账号必须使用原加载器。
    const receiver=this.multi ? this.scope(bot).receiver : this.loader
    return this.routing.run(bot,()=>this.emitEvent(event,receiver))
  }

  // 上线/离线等系统事件只广播给监听器，不经过宿主 deal，避免误报“宿主没有接收基础事件”。
  dispatchSystem(event) {
    if(this.multi) {
      const bot=this.members.get(event.self_id)
      if(!bot || event.bot!==bot) return
      this.observeKeys()
      return this.routing.run(bot,()=>this.emitSystemEvent(event))
    }
    return this.emitSystemEvent(event)
  }

  emitSystemEvent(event) {
    const parts=[event.post_type,event.notice_type,event.sub_type].filter(Boolean)
    const names=[...new Set(parts.map((_,index)=>parts.slice(0,index+1).join('.')))].reverse()
    if(event.bot && event.bot!==this.root && this.members.get(event.self_id)===event.bot) {
      try { event.bot.em?.(parts.join('.'),event) }
      catch { this.logger.warn?.('账号事件监听器异常') }
    }
    for(const name of names) {
      try { this.root.emit(name,event) }
      catch (error) { this.logger.error?.(`事件监听器异常：${error.code || error.name || 'ERROR'}`) }
    }
  }

  emitEvent(event,receiver) {
    const kind=event.post_type==='message'?event.message_type:event.post_type==='notice'?event.notice_type:event.request_type
    const parts=[event.post_type,kind,event.sub_type].filter(Boolean)
    if(event.bot && event.bot!==this.root && this.members.get(event.self_id)===event.bot) {
      try { event.bot.em?.(parts.join('.'),event) }
      catch { this.logger.warn?.('账号事件监听器异常') }
    }
    // 闪传进度不携带操作者，只交给明确订阅者。
    if(event.notice_type==='llbot' && event.sub_type==='flash_file') {
      this.root.emit('notice.llbot.flash_file',event)
      return
    }
    const names = [...new Set(parts.map((_, index) => parts.slice(0, index + 1).join('.')))].reverse()
    const tracked = {receiver,bot:event.bot,name:names[0]}
    this.tracking.set(event, tracked)
    try {
      for (const name of names) {
        try { this.root.emit(name, event) } catch (error) { this.logger.error?.(`事件监听器异常：${error.code || error.name || 'ERROR'}`) }
      }
      if (!tracked.task) this.logger.warn?.('宿主没有接收基础事件，请确认是支持 skip_login 的 Miao-Yunzai 并重启')
      // 事件交给云崽后即可处理下一条，插件任务在宿主内独立运行。
    } finally { this.tracking.delete(event) }
  }

  restorePatches() {
    for (const { target, key, original, installed } of this.patches.reverse()) {
      const current = Object.getOwnPropertyDescriptor(target, key)
      if (current?.get !== installed.get || current?.value !== installed.value) continue
      if (original) Object.defineProperty(target, key, original)
      else delete target[key]
    }
    this.patches = []
    this.view = null
  }

  stop() {
    if (this.loader.deal === this.dealWrapper) this.loader.deal = this.originalDeal
    this.restorePatches()
    this.members.clear()
    // 不禁用 AsyncLocalStorage：已启动的旧插件任务仍应保留原账号上下文。
    this.primary=null
    this.installed=false
    this.bot = null
  }
}
