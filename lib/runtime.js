import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { LLBotAdapter } from './adapter.js'
import { AccountManager } from './manager.js'
import { fault, runtimeKey } from './util.js'

export { runtimeKey }

// 配置变更串行执行。变更的会话完成登录核对后再替换磁盘文件。
export class Runtime {
  constructor(options) {
    this.options={...options,mayDispatch:adapter=>!this.staging||this.staging.has(adapter)}
    this.pending=Promise.resolve()
  }
  start(config) {
    this.config=config
    if (!config.enabled) return
    const Driver=config.accounts?.length?AccountManager:LLBotAdapter
    this.current=new Driver({...this.options,config})
    this.current.start()
  }
  async replace(config) {
    const prev=this.current
    if(config.enabled && config.accounts?.length && prev instanceof AccountManager &&
       config.compatibility.defaultBot===prev.config.compatibility.defaultBot) {
      await prev.apply(config)
      this.config=config
    } else {
      await prev?.stop()
      this.current=undefined
      this.start(config)
    }
  }
  sessions() {
    return this.current instanceof AccountManager?[...this.current.adapters.values()]:this.current?[this.current]:[]
  }
  async waitReady(old,timeout) {
    const waiting=this.sessions().filter(a=>!old.has(a))
    const until=Date.now()+timeout
    while(waiting.some(a=>a.state!=='ready')) {
      if(waiting.some(a=>a.disposed) || Date.now()>=until)
        throw fault('APPLY_FAILED','新连接未就绪，已取消变更')
      await sleep(40)
    }
  }
  apply(config,commit=async()=>{},timeout=12000) {
    const task=this.pending.then(async()=>{
      if(this.stopped) throw fault('STOPPED','适配器已停止')
      if(isDeepStrictEqual(config,this.config)&&!this.sessions().some(a=>a.disposed)) return commit()
      const previous=this.config
      const old=new Set(this.sessions())
      this.staging=old
      try {
        await this.replace(config)
        await this.waitReady(old,timeout)
        await commit()
      } catch(error) {
        // 恢复旧连接并按其原有策略重连。回滚不需要新令牌。
        await this.replace(previous)
        this.options.logger?.warn?.('配置更新失败，已恢复原配置并启动原连接')
        throw error
      } finally {
        this.staging=undefined
        for(const adapter of this.sessions()) if(adapter.state==='ready' && adapter.verified) {
          void adapter.startWebSession()
          adapter.queue.resume()
        }
      }
    })
    this.pending=task.catch(()=>{})
    return task
  }
  async stop() {
    this.stopped=true
    await this.pending
    await this.current?.stop()
    this.current=undefined
  }
}
