import { accepts } from './routing.js'
import { isDeepStrictEqual } from 'node:util'
import { LLBotAdapter } from './adapter.js'
import { MiaoBridge } from './host/miao.js'
import { accountConfig } from './config.js'
import { fault, qqId } from './util.js'

// 一个宿主只包装一次加载器。每个账号独享协议连接、队列、联系人、申请及消息缓存。
export class AccountManager {
  constructor({config,root,loader,hostReady,mayDispatch,logger=console,globals=globalThis}) {
    this.options={root,loader,hostReady,logger,mayDispatch}
    this.adapters=new Map()
    this.config=config
    this.bridge=new MiaoBridge(root,loader,{logger,globals,multi:true,defaultBot:config.compatibility.defaultBot})
    try {
      for(const row of config.accounts) if(row.enabled) this.add(row.selfId,config)
      this.select(config.defaultAccount)
    } catch(err) { this.bridge.stop(); throw err }
  }

  add(id,config) {
    const adapter=new LLBotAdapter({...this.options,bridge:this.bridge,config:accountConfig(config,id)})
    // 未连接时仍能标识默认账号，但仅在 get_login_info 确认后挂载 Bot[id]。
    adapter.bot.uin=id
    adapter.accepts=packet=>accepts(this.config,id,packet)
    this.adapters.set(id,adapter)
    return adapter
  }
  get(id=this.defaultId) { return this.adapters.get(Number(id)) }
  select(id) {
    const next=this.get(qqId(id))
    if(!next) throw fault('INVALID_CONFIG','默认账号必须存在且已启用')
    this.defaultId=next.bot.uin
    this.bridge.primary=next.bot
    this.bridge.managedIds=new Set(this.config.accounts.map(r=>r.selfId))
  }
  status() {
    return this.config.accounts.map(({selfId,name,enabled,connection})=>({
      selfId,name,enabled,isDefault:this.defaultId===selfId,mode:connection.mode,
      state:'disabled',connected:false,online:false,...this.get(selfId)?.status()
    }))
  }
  start() { for(const adapter of this.adapters.values()) adapter.start() }

  reconnect(id=this.defaultId) {
    const adapter=this.get(id)
    if(!adapter) throw fault('ACCOUNT_NOT_READY','未启用该账号')
    return adapter.reconnect()
  }

  // 正式环境和测试台共用。仅修改路由、名称和过滤规则时保留原会话。
  async apply(config) {
    if (this.updating || this.disposed) throw fault('BUSY','账号管理器正在更新或已停止')
    if (!config.accounts?.some(r=>r.selfId===config.defaultAccount && r.enabled)
      || config.compatibility.defaultBot!==this.config.compatibility.defaultBot) throw fault('INVALID_CONFIG','切换模式需要重启')
    this.updating=true
    try {
      const next=new Set(config.accounts.filter(r=>r.enabled).map(r=>r.selfId))
      const retiring=[]
      for(const [id,adapter] of this.adapters) {
        if(next.has(id) && !adapter.disposed && isDeepStrictEqual(adapter.config,accountConfig(config,id))) continue
        this.adapters.delete(id)
        retiring.push(adapter.stop())
      }
      this.config=config
      const added=[]
      for(const id of next) if(!this.get(id)) added.push(this.add(id,config))
      this.select(config.defaultAccount)
      await Promise.all(retiring)
      if(!this.disposed) for(const adapter of added) adapter.start()
    } finally {this.updating=false}
  }

  async stop() {
    this.disposed=true
    await Promise.all([...this.adapters.values()].map(adapter=>adapter.stop()))
    this.bridge.stop()
    this.adapters.clear()
  }
}
