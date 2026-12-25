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
    this.candidates=null
    this.candidateConfig=null
    this.config=config
    this.bridge=new MiaoBridge(root,loader,{logger,globals,multi:true,defaultBot:config.compatibility.defaultBot})
    try {
      for(const row of config.accounts) if(row.enabled) this.add(row.selfId,config)
      this.select(config.defaultAccount)
    } catch(err) { this.bridge.stop(); throw err }
  }

  add(id,config,target=this.adapters,staged=false) {
    const baseMayDispatch=this.options.mayDispatch || (()=>true)
    const adapter=new LLBotAdapter({...this.options,mayDispatch:staged?()=>false:baseMayDispatch,bridge:this.bridge,config:accountConfig(config,id)})
    adapter._baseMayDispatch=baseMayDispatch
    adapter._staged=staged
    if (staged) adapter.pendingAttach=true
    // 未连接时仍能标识默认账号，但仅在 get_login_info 确认后挂载 Bot[id]。
    adapter.bot.uin=id
    adapter.accepts=packet=>accepts(this.config,id,packet)
    target.set(id,adapter)
    return adapter
  }
  get(id=this.defaultId) { return this.candidates?.get(Number(id)) || this.adapters.get(Number(id)) }
  select(id) {
    const next=this.get(qqId(id))
    if(!next) throw fault('INVALID_CONFIG','默认账号必须存在且已启用')
    this.defaultId=next.bot.uin
    this.bridge.primary=next.bot
    this.bridge.managedIds=new Set(this.config.accounts.map(r=>r.selfId))
  }
  sessions() {
    return [...new Set([...this.adapters.values(), ...(this.candidates?.values() || [])])]
  }
  status() {
    return this.config.accounts.map(({selfId,name,enabled,connection})=>({
      selfId,name,enabled,isDefault:this.defaultId===selfId,mode:connection.mode,
      state:'disabled',connected:false,online:false,...this.get(selfId)?.status()
    }))
  }
  start() { for(const adapter of this.adapters.values()) adapter.start() }
  activate() { for(const adapter of this.adapters.values()) adapter.activate() }

  reconnect(id=this.defaultId) {
    const adapter=this.get(id)
    if(!adapter) throw fault('ACCOUNT_NOT_READY','未启用该账号')
    return adapter.reconnect()
  }

  // 准备候选连接。旧连接和路由在提交前保持不变，候选适配器不会挂载到宿主。
  async prepare(config) {
    if (this.updating || this.disposed) throw fault('BUSY','账号管理器正在更新或已停止')
    if (!config.accounts?.some(r=>r.selfId===config.defaultAccount && r.enabled)
      || config.compatibility.defaultBot!==this.config.compatibility.defaultBot) throw fault('INVALID_CONFIG','切换模式需要重启')
    this.updating=true
    const next=new Map()
    try {
      for(const row of config.accounts.filter(r=>r.enabled)) {
        const prior=this.adapters.get(row.selfId)
        if(prior && !prior.disposed && isDeepStrictEqual(prior.config,accountConfig(config,row.selfId))) next.set(row.selfId,prior)
        else next.set(row.selfId,this.add(row.selfId,config,next,true))
      }
      this.candidates=next
      this.candidateConfig=config
      for(const adapter of next.values()) if(adapter!==this.adapters.get(adapter.bot.uin)) adapter.start()
    } catch(error) {
      for(const adapter of next.values()) if(adapter!==this.adapters.get(adapter.bot.uin)) await adapter.stop().catch(()=>{})
      this.candidates=null
      this.candidateConfig=null
      this.updating=false
      throw error
    }
  }

  async commitCandidate() {
    if(!this.candidates) return
    const next=this.candidates
    const retiring=[]
    for(const [id,adapter] of this.adapters) if(next.get(id)!==adapter) retiring.push(adapter.stop())
    this.config=this.candidateConfig
    this.adapters=next
    this.candidates=null
    this.candidateConfig=null
    this.select(this.config.defaultAccount)
    await Promise.all(retiring)
    for(const adapter of this.adapters.values()) if(adapter._staged) {
      adapter.mayDispatch=adapter._baseMayDispatch
      adapter._staged=false
    }
    this.updating=false
    if(!this.disposed) for(const adapter of this.adapters.values()) adapter.activate()
  }

  async rollbackCandidate() {
    if(!this.candidates) { this.updating=false; return }
    for(const [id,adapter] of this.candidates) if(this.adapters.get(id)!==adapter) await adapter.stop().catch(()=>{})
    this.candidates=null
    this.candidateConfig=null
    this.updating=false
  }

  // 正式环境和测试台共用的直接应用入口；Runtime 会把 prepare/commit 放进磁盘事务。
  async apply(config) {
    await this.prepare(config)
    try {
      const until=Date.now()+12000
      while([...this.candidates.values()].some(a=>a.state!=='ready')) {
        if([...this.candidates.values()].some(a=>a.disposed)||Date.now()>=until) throw fault('APPLY_FAILED','新连接未就绪，已取消变更')
        await new Promise(resolve=>setTimeout(resolve,40))
      }
      await this.commitCandidate()
    } catch(error) {
      await this.rollbackCandidate()
      throw error
    }
  }

  async stop() {
    this.disposed=true
    await Promise.all(this.sessions().map(adapter=>adapter.stop()))
    this.bridge.stop()
    this.adapters.clear()
    this.candidates=null
  }
}
