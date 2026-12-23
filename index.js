import { loadConfig } from './lib/config.js'
import { Runtime, runtimeKey } from './lib/runtime.js'
import { AccountManager } from './lib/manager.js'
import { loaderBarrier } from './lib/host/miao.js'
import { loggerFor } from './lib/util.js'
import { inspectPeer, formatReport, result } from './lib/diagnostic.js'

const slot = Symbol.for('miao.llbot-adapter.instance')
const folder=new URL('./config/',import.meta.url)
export async function reloadConfig() {
  const runtime=globalThis[runtimeKey]
  if(!runtime) throw new Error('未初始化运行环境')
  const {config}=await loadConfig(folder,process.env,{create:false})
  return runtime.apply(config)
}
const log = loggerFor(globalThis.logger || console)

export function getManager() { return globalThis[runtimeKey]?.current instanceof AccountManager ? globalThis[runtimeKey].current : undefined }
export function getAdapter(id) {
  const current=globalThis[runtimeKey]?.current
  if (current instanceof AccountManager) return current.get(id)
  return id==null || current?.bot.uin===Number(id) ? current : undefined
}
const checking = new WeakSet()

export const apps = globalThis.plugin ? {
  diagnostic: class extends globalThis.plugin {
    constructor() {
      super({ name: 'LLBot 连接诊断', dsc: '查看 LLBot 适配状态', event: 'message', rule: [{ reg: '^#(?:llbot|LLBot|LLBOT)(?:状态|诊断|统计|重载|刷新|重连)$', fnc: 'status', permission: 'master' }] })
    }
    async status(e = this.e) {
      const adapter = getAdapter(e?.self_id)
      const status = adapter?.status()
      if(status && /统计$/.test(e?.msg)) {
        const rows=getManager()?.status()??[status]
        return this.reply(rows.filter(r=>r.metrics).map(r=>{
          const m=r.metrics
          return r.uin+' · '+r.state+' · 收 '+m.received+' / 发 '+m.sent+' · 过滤 '+m.filtered+
            ' · API '+m.calls+' 次 / 错误 '+m.errors+' ('+m.errorRate+'%) · 平均 '+m.averageMs+' ms · 断线 '+m.disconnects
        }).join('\n'))
      }
      if(status && /刷新$/.test(e?.msg)) return this.reply(await adapter.refresh()?'联系人已刷新':'账号未就绪或刷新未完成')
      if(status && /(?:重载|重连)$/.test(e?.msg)) {
        const reconnect=/重连$/.test(e.msg)
        if(globalThis.localLab&&!reconnect) return this.reply('测试台请使用锅巴配置进行热更新')
        await this.reply(reconnect?'即将重连当前账号':'即将重载配置，结果请查看云崽日志')
        // 先结束当前事件队列中的指令，避免关闭连接时等待自身。
        setTimeout(async()=>{
          try {
            if(reconnect) adapter.reconnect()
            else {await reloadConfig();log.info('配置已重载')}
          } catch(err) {log.error('操作失败 '+(err.code||'CONFIG_ERROR'))}
        },30).unref()
        return true
      }
      if (status?.state === 'ready' && /诊断$/.test(e?.msg)) {
        if (checking.has(adapter)) return this.reply(formatReport(result('BUSY')))
        checking.add(adapter)
        const generation = adapter.generation
        try {
          const report = await inspectPeer(action => {
            if (generation !== adapter.generation) throw Object.assign(new Error(), { code:'DISCONNECTED' })
            return adapter.bot.llbot.call(action)
          }, status.uin)
          if (generation === adapter.generation) return this.reply(formatReport(report))
          return false
        } finally { checking.delete(adapter) }
      }
      return this.reply(status ? `LLBot ${status.state}\n${status.mode === 'reverse-ws' ? '反向' : '正向'} WS：${status.connected ? '已连接' : '未连接'}\nQQ：${status.online ? '在线' : '离线/未知'}\n账号：${status.uin ?? '未知'}\n好友：${status.friends} / 群：${status.groups}\n排队：${status.queued} / API：${status.pending}` : 'LLBot 适配器未启用')
    }
  }
} : {}

async function boot() {
  if (!globalThis.Bot || globalThis[slot]) return
  const { config, created } = await loadConfig(new URL('./config/', import.meta.url))
  if (created) log.info('已生成 config/config.yaml；配置 LLBot 后设 enabled: true 并重启云崽')
  if (!config.enabled) log.info('适配器未启用，等待锅巴配置')
  // 只有安装在 Miao 的 plugins/llbot-adapter 内并启用后才读取宿主模块。
  const cfg = (await import(new URL('../../lib/config/config.js', import.meta.url))).default
  if (cfg.package?.name?.includes('trss')) throw new Error('TRSS 请使用内置 OneBotv11 适配器')
  if (!cfg.bot.skip_login) {
    if(!config.enabled) return
    throw new Error('请先设置 Miao config/config/bot.yaml 中 skip_login: true')
  }
  const loader = (await import(new URL('../../lib/plugins/loader.js', import.meta.url))).default
  const barrier = loaderBarrier(loader)
  try {
    const runtime=new Runtime({root:globalThis.Bot,loader,hostReady:barrier.ready,logger:log})
    runtime.start(config)
    const stop=runtime.stop.bind(runtime)
    runtime.stop=async()=>{
      barrier.cancel()
      await stop()
      if (globalThis[slot]===runtime) { delete globalThis[slot]; delete globalThis[runtimeKey] }
    }
    globalThis[slot]=globalThis[runtimeKey]=runtime
  } catch (error) { barrier.cancel(); throw error }
}

await boot().catch(error => {
  // YAML 解析异常自带原文，不能把含 token 的配置行写进日志。
  const reason = error.name === 'YAMLParseError' ? '请检查 config/config.yaml 的 YAML 格式'
    : error.code === 'INVALID_CONFIG' || !error.code ? error.message : error.code
  log.error(`启动失败：${reason}`)
})
