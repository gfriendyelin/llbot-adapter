import { OneBotClient } from './onebot/client.js'
import { qqId } from './util.js'

// 所有输出均由固定文本、枚举和数值组成，不拼接配置、原始异常、上报包或远端 wording。
const messages = {
  CONFIG_OK:'配置有效，本次未连接',
  CONFIG_MISSING:'找不到配置文件，请先复制 config/default.yaml 为 config/config.yaml',
  INVALID_CONFIG:'配置读取或校验失败，请核对 YAML 格式、地址、令牌与机器人账号设置',
  BAD_ARGS:'参数无效，使用 --help 查看用法',
  READY:'账号在线，基础接口正常',
  DEGRADED:'账号在线，部分可选接口不可用或未能确认',
  QQ_OFFLINE:'协议已连接，QQ 账号离线，请检查登录状态',
  STATUS_BAD:'协议端报告状态异常，请检查 LLBot 的运行状态',
  STATUS_UNKNOWN:'未取得有效的在线状态，不能确认 QQ 在线',
  ACCOUNT_MISMATCH:'账号与 expectedSelfId 不符，已停止后续检查',
  INVALID_LOGIN:'登录接口未返回有效的机器人账号',
  WS_AUTH:'握手鉴权失败，请核对两端 Token',
  WS_POLICY:'连接被策略拒绝，请检查 Token、路径和访问限制',
  WS_HANDSHAKE:'WebSocket 握手失败，请确认使用收发一体的 OneBot 11 端口',
  EADDRINUSE:'监听端口已占用，请停止使用此端口的适配器或另选端口',
  ECONNREFUSED:'端口拒绝连接，请检查正向 WS 是否已启用',
  ENOTFOUND:'服务器地址无法解析',
  WS_PATH:'反向 WS 路径不匹配',
  WS_ROLE:'请将反向连接改为 Universal 收发一体模式',
  WS_TIMEOUT:'等待 WS 连接超时，请核对服务与连接方向',
  WS_ERROR:'WebSocket 异常，请检查网络、证书与端口',
  API_TIMEOUT:'接口响应超时，请确认使用收发一体的 WS 连接',
  API_ERROR:'接口调用失败，请检查协议端是否支持或允许该接口',
  DISCONNECTED:'连接中断，本次没有重试',
  BUSY:'已有诊断正在进行，请稍后再试'
}
export function result(code, details={}) {
  if (!Object.hasOwn(messages,code)) code='WS_ERROR'
  const level = code==='DEGRADED' ? 'warn' : ['READY','CONFIG_OK'].includes(code) ? 'ok' : 'error'
  return { level, code, summary:messages[code], ...details }
}

export function formatReport(report) {
  const lines=['LLBot · '+report.code, report.summary]
  if(report.mode) lines.push((report.mode==='reverse-ws'?'反向':'正向')+' WS · '+(report.pinned?'已指定账号':'未指定预期账号'))
  if(report.code==='CONFIG_OK' && report.enabled===false) lines.push('配置中的适配器处于停用状态')
  if(report.checks) for (const r of report.checks) {
    const labels={yes:'是',no:'否',ok:'正常',unknown:'未确认',failed:'失败'}
    lines.push(r.name+' · '+labels[r.state]+(r.error?' ('+r.error+')':'')+' · '+r.ms+' ms')
  }
  return lines.join('\n')
}

const safeCode = err => ['API_TIMEOUT','DISCONNECTED','ACCOUNT_NOT_READY','STOPPED'].includes(err?.code)
  ? err.code==='API_TIMEOUT'?'API_TIMEOUT':'DISCONNECTED' : 'API_ERROR'

// 调用集合固定，不支持外部指定 action。不读消息、群列表、好友列表或凭据。
export async function inspectPeer(call, expectedSelfId) {
  const checks=[]
  async function read(name, classify) {
    const start=Date.now()
    const row={name}
    checks.push(row)
    try {
      const {data}=await call(name)
      row.state=classify(data)
      return data
    } catch (err) {
      row.state='failed'
      row.error=safeCode(err)
    } finally { row.ms=Math.max(0, Date.now()-start) }
  }
  const finish=code=>result(code,{checks})
  let id
  await read('get_login_info',data=>{
    try { id=qqId(data?.user_id) } catch { return 'unknown' }
    return expectedSelfId!=null && id!==Number(expectedSelfId)?'no':'ok'
  })
  if(!id) return finish(checks[0].error || 'INVALID_LOGIN')
  if(checks[0].state==='no') return finish('ACCOUNT_MISMATCH')
  const status=await read('get_status',v=>v?.online===false || v?.good===false?'no':v?.online===true?'ok':'unknown')
  if(checks[1].error) return finish(checks[1].error)
  if(status?.online===false) return finish('QQ_OFFLINE')
  if(status?.good===false) return finish('STATUS_BAD')
  if(status?.online!==true) return finish('STATUS_UNKNOWN')
  const capability=v=>v?.yes===true?'yes':v?.yes===false?'no':'unknown'
  await Promise.all([
    read('get_version_info',v=>typeof v?.app_name==='string' && v.app_name.trim()?'ok':'unknown'),
    read('can_send_image',capability), read('can_send_record',capability)
  ])
  if(checks.some(c=>c.error==='DISCONNECTED')) return finish('DISCONNECTED')
  return finish(checks.every(r=>['ok','yes'].includes(r.state))?'READY':'DEGRADED')
}

export async function diagnose(config,{ connect=false, waitMs=10000, onListening }={}) {
  const { connection, account }=config
  const info={mode:connection.mode, pinned:account.expectedSelfId!=null, enabled:config.enabled}
  if(!connect) return result('CONFIG_OK',info)
  const client=new OneBotClient({...connection,apiTimeoutMs:Math.min(connection.apiTimeoutMs,5000)},{
    expectedSelfId:account.expectedSelfId,logger:{},reconnect:false
  })
  let timer, refusal, closedCode
  try {
    const failure=await new Promise(resolve=>{
      timer=setTimeout(()=>resolve(refusal || 'WS_TIMEOUT'), waitMs)
      client.on('refused',code=>{refusal=code})
      client.once('listening',address=>onListening?.(address))
      client.once('listenError',err=>resolve(err.code==='EADDRINUSE'?'EADDRINUSE':'WS_ERROR'))
      client.once('error',err=>resolve(err.code==='ETIMEDOUT'?'WS_TIMEOUT':err.code))
      client.once('close',code=>{closedCode=code; resolve('DISCONNECTED')})
      client.once('open',()=>resolve(null))
      client.start()
    })
    clearTimeout(timer)
    if(failure) return result(failure,info)
    const report=await inspectPeer(name=>client.call(name),account.expectedSelfId)
    if(closedCode===1008) return result('WS_POLICY',info)
    return {...report,...info}
  } catch { return result('WS_ERROR',info) }
  finally { clearTimeout(timer); await client.stop() }
}
