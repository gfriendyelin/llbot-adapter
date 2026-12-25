import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { LLBotAdapter } from './adapter.js'
import { AccountManager } from './manager.js'
import { loadConfig } from './config.js'
import { fault, runtimeKey } from './util.js'

export { runtimeKey }

// 配置变更串行执行。变更的会话完成登录核对后再替换磁盘文件。
export class Runtime {
  constructor(options) {
    // 事务准备和持久化期间，旧连接与候选连接都禁止宿主业务调用；内部登录查询不经过此门。
    this.options={...options,mayDispatch:()=>!this.staging}
    this.pending=Promise.resolve()
  }
  createDriver(config) {
    // 单账号与 accountConfig 一样持有独立的顶层配置，更新开关时不修改调用方的快照。
    return config.accounts?.length ? new AccountManager({...this.options,config})
      : new LLBotAdapter({...this.options,config:{...config}})
  }
  start(config,{commit=true}={}) {
    if (commit) this.config=config
    if (!config.enabled) return
    this.current=this.createDriver(config)
    this.current.start()
  }
  async replace(config) {
    const prev=this.current
    if(config.enabled && config.accounts?.length && prev instanceof AccountManager &&
       config.compatibility.defaultBot===prev.config.compatibility.defaultBot) {
      await prev.prepare(config)
      this.candidateConfig=config
    } else {
      this.candidateConfig=config
      // 完整模式切换也先建立脱钩候选连接，旧连接继续保留到磁盘提交
      // 成功之后，避免失败时出现无谓的断线窗口和半切换路由。
      if (config.enabled) {
        this.candidate=this.createDriver(config)
        const sessions=this.candidate instanceof AccountManager ? this.candidate.adapters.values() : [this.candidate]
        for (const adapter of sessions) {
          adapter.pendingAttach=true
          adapter._fullCandidate=true
        }
        this.candidate.start()
      } else {
        this.candidate=undefined
      }
    }
  }
  sessions() {
    const current=this.current instanceof AccountManager?this.current.sessions():this.current?[this.current]:[]
    const candidate=this.candidate instanceof AccountManager?this.candidate.sessions():this.candidate?[this.candidate]:[]
    return [...new Set([...current,...candidate])]
  }
  async waitReady(old,timeout) {
    const waiting=this.sessions().filter(a=>!old.has(a))
    const until=Date.now()+timeout
    while(waiting.some(a=>a.state!=='ready')) {
      if(waiting.some(a=>a.disposed || ['failed','stopped'].includes(a.state)) || Date.now()>=until)
        throw fault('APPLY_FAILED','新连接未就绪，已取消变更')
      await sleep(40)
    }
  }
  async commitCandidate() {
    if(this.current instanceof AccountManager && this.current.candidates) {
      await this.current.commitCandidate()
      this.config=this.current.config
    } else if(this.candidateConfig!==undefined) {
      const next=this.candidate
      const previous=this.current
      this.config=this.candidateConfig
      this.current=next
      this.candidate=undefined
      this.candidateConfig=undefined
      await previous?.stop()
      this.current?.activate?.()
    }
    this.candidateConfig=undefined
  }
  async rollbackCandidate(previous,timeout) {
    if(this.current instanceof AccountManager && this.current.candidates) {
      await this.current.rollbackCandidate()
      this.candidateConfig=undefined
      return
    }
    if (this.candidate) {
      await this.candidate.stop().catch(()=>{})
      this.candidate=undefined
      this.candidateConfig=undefined
      return
    }
    if(this.candidateConfig!==undefined) {
      this.candidateConfig=undefined
    }
  }
  async _applyNow(config,commit=async()=>{},timeout=12000,rollback=async()=>{}) {
       if(this.stopped) throw fault('STOPPED','适配器已停止')
       const previous=this.config
       const old=new Set(this.sessions())
       if(previous && ![...old].some(a=>a.disposed)) {
         if(isDeepStrictEqual(config,previous)) return commit()
         // 仅变更事件开关无需重连（尤其不能重复绑定反向 WS 端口）。先持久化再生效。
         const {notices,requests}=config.events
         if(isDeepStrictEqual(config,{...previous,events:{...previous.events,notices,requests}})) {
           await commit()
           this.config=config
           if(this.current instanceof AccountManager) this.current.config=config
           for(const adapter of old) {
             adapter.config.events=config.events
             Object.assign(adapter.bot.llbot.capabilities,{notices,requests})
             if(!requests) adapter.bot.requests.pending.clear()
           }
           return
         }
       }
       this.staging=old
       for (const adapter of old) adapter.queue?.pause(false)
       let commitAttempted=false
       try {
         await this.replace(config)
         await this.waitReady(old,timeout)
         commitAttempted=true
         await commit()
         await this.commitCandidate()
       } catch(error) {
         if (commitAttempted) {
           try { await rollback() }
           catch (rollbackError) { this.options.logger?.error?.(`配置文件回滚失败：${rollbackError.code || rollbackError.name || 'ERROR'}`) }
         }
         // 候选连接尚未提交时只销毁候选；完整模式切换才重启旧配置。
         await this.rollbackCandidate(previous,timeout)
         this.options.logger?.warn?.('配置更新失败，已恢复原配置并保留原连接')
         throw error
       } finally {
         this.staging=undefined
         for(const adapter of this.sessions()) if(adapter.state==='ready' && adapter.verified) adapter.activate?.()
       }
  }
  apply(config,commit=async()=>{},timeout=12000,rollback=async()=>{}) {
    const task=this.pending.then(()=>this._applyNow(config,commit,timeout,rollback))
    this.pending=task.catch(()=>{})
    return task
  }
  reloadFromDisk(directory,env=process.env,timeout=12000) {
    const task=this.pending.then(async()=>{
      const {config}=await loadConfig(directory,env,{create:false})
      return this._applyNow(config,async()=>{},timeout)
    })
    this.pending=task.catch(()=>{})
    return task
  }
  async stop() {
    this.stopped=true
    await this.pending
    await this.candidate?.stop()
    this.candidate=undefined
    await this.current?.stop()
    this.current=undefined
  }
}
