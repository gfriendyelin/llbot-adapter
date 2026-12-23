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
  constructor(root, loader, { logger = console, defaultBot = true, globals = globalThis, multi = false } = {}) {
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
    if (multi) this.routing = new AsyncLocalStorage()
    this.patches = []
    this.tracking = new WeakMap()
    this.originalDeal = loader.deal
    if (typeof this.originalDeal !== 'function') throw fault('UNSUPPORTED_HOST', '宿主缺少插件加载器 deal 接口')
    const bridge = this
    // Miao 的事件监听器不返回 deal 的 Promise。仅跟踪本适配器事件，
    // 使同一会话按实际插件处理完成顺序前进，并捕获异步插件错误。
    this.dealWrapper = function(event, ...args) {
      const tracked = bridge.tracking.get(event)
      if (!tracked) return bridge.originalDeal.call(this, event, ...args)
      if (!tracked.task) {
        const receiver = tracked.receiver || this
        tracked.task = Promise.resolve().then(() => bridge.originalDeal.call(receiver, event, ...args)).catch(error => {
          bridge.logger.error?.(`宿主处理事件失败：${error.code || error.name || 'ERROR'}`)
        })
      }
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

  observeContext() {
    const base = this.globals.plugin?.prototype
    const original = base?.awaitContext
    if (typeof original !== 'function') return
    const tracking = this.tracking
    // awaitContext 先同步登记上下文，再等待同会话的下一条消息。
    // 登记成功后只释放队列槽位，原插件仍会等到回复或超时。
    this.patch(base, 'awaitContext', { writable: true, value: function (...args) {
      const result = original.apply(this, args)
      tracking.get(this.e)?.release()
      return result
    } })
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
      this.observeContext()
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
    if(!this.multi) return this.emitEvent(event)
    const bot=this.members.get(event.self_id)
    if(!bot || event.bot!==bot) return
    this.observeKeys()
    return this.routing.run(bot,()=>this.emitEvent(event,this.scope(bot).receiver))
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

  async emitEvent(event,receiver) {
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
    const tracked = {receiver}
    const waitingForReply = new Promise(resolve => { tracked.release = resolve })
    this.tracking.set(event, tracked)
    try {
      for (const name of names) {
        try { this.root.emit(name, event) } catch (error) { this.logger.error?.(`事件监听器异常：${error.code || error.name || 'ERROR'}`) }
      }
      if (!tracked.task) this.logger.warn?.('宿主没有接收基础事件，请确认是支持 skip_login 的 Miao-Yunzai 并重启')
      else await Promise.race([tracked.task, waitingForReply])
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
    this.routing?.disable()
    this.primary=null
    this.installed=false
    this.bot = null
  }
}
