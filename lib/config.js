import { filters, validateRoutes } from './routing.js'
import fs from 'node:fs/promises'
import { isIP } from 'node:net'
import { parse } from 'yaml'
import { fault, qqId } from './util.js'

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
// icqq 0.6.10 Domain, including the explicitly configured default domain.
const webDomains=new Set(['',...'aq buluo connect docs game gamecenter haoma id kg mail mma office openmobile qqweb qun qzone ti v vip y'.split(' ').map(s=>s+'.qq.com')])
export function merge(base, input) {
  const result = { ...base }
  for (const [key, value] of Object.entries(input)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue
    result[key] = plain(value) && plain(base[key]) ? merge(base[key], value) : value
  }
  return result
}

export function validateConfig(config, env = process.env) {
  if (config.accounts !== undefined && !Array.isArray(config.accounts)) throw fault('INVALID_CONFIG','accounts 必须是列表')
  if (config.accounts?.length) return validateAccounts(config,env)
  if (config.defaultAccount != null) throw fault('INVALID_CONFIG','单账号配置请清空 defaultAccount')
  return validateSingle(config,env)
}

function validateSingle(config, env) {
  const c = structuredClone(config)
  const bad = message => { throw fault('INVALID_CONFIG', message) }
  if (!['independent','single'].includes(c.groupMode??'independent')) bad('groupMode 仅支持 independent 或 single')
  if (!['reject','node'].includes(c.compatibility?.forwardQuote??'reject')) bad('forwardQuote 仅支持 reject 或 node')
  for (const v of [c.compatibility?.parseCQ,c.media?.transcode]) if(v!==undefined && typeof v!=='boolean') bad('CQ 和转码开关必须是布尔值')
  const refresh=c.cache?.refreshSeconds??0
  const domains=c.compatibility?.webSessionDomains
  if(domains!==undefined) {
    if(!Array.isArray(domains)||domains.some(d=>!webDomains.has(d))||new Set(domains).size!==domains.length)
      bad('webSessionDomains 仅允许不重复的 icqq Domain')
    if(domains.length && c.account?.expectedSelfId==null) bad('启用网页会话前请固定机器人账号')
  }
  if(!Number.isInteger(refresh)||refresh<0||refresh>86400||(refresh>0&&refresh<30)) bad('定时刷新需要 0 或 30 到 86400 秒')
  if (typeof c.enabled !== 'boolean') bad('enabled 必须为 true 或 false')
  if (!['forward-ws','reverse-ws'].includes(c.connection?.mode)) bad('connection.mode 必须为 forward-ws 或 reverse-ws')
  if (typeof c.connection.token !== 'string' || typeof c.connection.tokenEnv !== 'string') bad('token/tokenEnv 必须为字符串')
  const fromEnv = c.connection.tokenEnv && Object.hasOwn(env,c.connection.tokenEnv) && env[c.connection.tokenEnv]
  c.connection.token = fromEnv || c.connection.token
  if (/[\r\n]/.test(c.connection.token)) bad('token 不能包含换行')
  if (c.connection.mode === 'reverse-ws') {
    const r = c.connection.reverse
    if (!r || typeof r.host !== 'string' || !isIP(r.host) || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535) bad('reverse 需要合法的监听 IP 和端口')
    if (typeof r.path !== 'string' || !/^\/[A-Za-z0-9_/-]*$/.test(r.path)) bad('reverse.path 需要以 / 开头且不带查询参数')
    if (!c.connection.token.trim() || c.account?.expectedSelfId == null) bad('反向 WS 必须设置 token 和 expectedSelfId')
  } else {
    let url
    try { url = new URL(c.connection.url) } catch { bad('connection.url 不是有效的 WS 地址') }
    if (!['ws:', 'wss:'].includes(url.protocol)) bad('connection.url 必须使用 ws:// 或 wss://')
    if (url.username || url.password || url.search || url.hash) bad('鉴权请用 token/tokenEnv，URL 不接受用户信息、查询参数或片段')
    if (url.pathname !== '/') bad('请使用 OneBot 正向 WS 的根路径 /')
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !c.connection.token.trim()) bad('非本机连接必须配置 token 或 tokenEnv')
  }
  for (const [object, key, min, max] of [
    [c.connection, 'apiTimeoutMs', 100, 600000],
    [c.connection, 'heartbeatTimeoutMs', 1000, 3600000],
    [c.connection, 'maxPayloadBytes', 1024, 134217728],
    [c.connection.reconnect, 'initialDelayMs', 100, 600000],
    [c.connection.reconnect, 'maxDelayMs', 100, 600000],
    [c.connection.reconnect, 'maxAttempts', 0, 1000],
    [c.media, 'inlineLimitBytes', 1, 67108864],
    [c.events, 'maxQueue', 1, 10000], [c.events, 'maxAgeMs', 100, 600000],
    [c.events, 'concurrency', 1, 32], [c.events, 'hostTaskLimit', 1, 1000], [c.events, 'hostTaskQueueLimit', 1, 10000], [c.cache, 'memberTtlMs', 0, 86400000],
    [c.cache, 'messageLimit', 1, 100000]
  ]) if (!Number.isSafeInteger(object?.[key]) || object[key] < min || object[key] > max) bad(`${key} 必须是 ${min}–${max} 范围的整数`)
  if (c.connection.reconnect.maxDelayMs < c.connection.reconnect.initialDelayMs) bad('maxDelayMs 不能小于 initialDelayMs')
  if (typeof c.connection.reconnect.enable !== 'boolean') bad('connection.reconnect.enable 必须是布尔值')
  if (![c.events.notices, c.events.requests].every(v => typeof v === 'boolean')) bad('notices/requests 必须为布尔值')
  if (!['reject','flatten','nodes'].includes(c.compatibility?.nestedForward)) bad('nestedForward 仅支持 reject、flatten 和 nodes')
  for (const value of [c.compatibility?.defaultBot, c.compatibility?.allowSelfTrigger, c.logging?.debug]) if (typeof value !== 'boolean') bad('compatibility/logging 开关必须为布尔值')
  if (!['disabled', 'shared'].includes(c.media.localFiles)) bad('media.localFiles 必须为 disabled 或 shared')
  if (!Array.isArray(c.media.pathMappings) || c.media.pathMappings.some(p => !plain(p) || typeof p.from !== 'string' || !p.from || typeof p.to !== 'string' || !p.to)) bad('pathMappings 必须为 from/to 路径列表')
  if (!plain(c.account)) bad('account 必须是配置对象')
  if (c.account.expectedSelfId != null) {
    try { c.account.expectedSelfId = qqId(c.account.expectedSelfId) }
    catch { bad('expectedSelfId 必须是 QQ 号或 null') }
  }
  if (c.connection.maxPayloadBytes < Math.ceil(c.media.inlineLimitBytes * 4 / 3) + 4096) bad('maxPayloadBytes 太小，无法容纳 inlineLimitBytes 对应的 Base64 消息')
  return c
}

// 多账号仅共用超时和消息策略，各行显式声明地址与令牌来源。
function validateAccounts(input,env) {
  const bad=message=>{throw fault('INVALID_CONFIG',message)}
  const ids=new Set(), urls=new Set(), ports=[]
  const {accounts,defaultAccount,...base}=input
  let selected
  try {selected=qqId(defaultAccount)} catch {bad('请选择有效的默认账号')}
  const rows=accounts.map((row,index)=>{
    const reject=msg=>bad('账号 '+(index+1)+' · '+msg)
    if (!plain(row)) reject('需要配置对象')
    let selfId
    try {selfId=qqId(row.selfId)} catch {reject('机器人 QQ 号无效')}
    if (ids.has(selfId)) reject('机器人 QQ 号重复')
    ids.add(selfId)
    if (row.enabled!==undefined && typeof row.enabled!=='boolean') reject('启用状态必须是布尔值')
    const name=row.name ?? String(selfId)
    if (typeof name!=='string' || !name.trim() || name.length>32 || /[\r\n]/.test(name)) reject('名称需为 1 至 32 个字符')
    if (!['forward-ws','reverse-ws'].includes(row.mode)) reject('连接模式无效')
    const enabled=row.enabled!==false
    const connection={...base.connection, mode:row.mode, token:row.token??'', tokenEnv:row.tokenEnv??'',
      url:row.url, reverse:{host:row.host??'127.0.0.1',port:row.port,path:row.path??'/onebot/v11/ws'}}
    if (row.mode==='forward-ws' && typeof row.url!=='string') reject('需要独立的正向地址')
    if (typeof connection.tokenEnv!=='string' || (connection.tokenEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(connection.tokenEnv))) reject('令牌环境变量名无效')
    const current={...base, connection, account:{expectedSelfId:selfId}}
    let checked
    try {
      // 禁用的账号仍校验地址格式，允许尚未向运行环境注入密钥。
      if (!enabled && !connection.token) connection.token='disabled'
      checked=validateSingle(current,env)
    } catch(e){reject(e.code==='INVALID_CONFIG'?e.message:'连接配置无效')}
    if(!enabled) checked.connection.token=''
    else if(row.mode==='forward-ws') {
      const address=new URL(row.url).href
      if(urls.has(address)) reject('启用的正向 WS 地址重复')
      urls.add(address)
    } else {
      const {host,port}=connection.reverse
      const wild=h=>['0.0.0.0','::'].includes(h)
      if(ports.some(p=>p.port===port && (p.host===host || wild(host) || wild(p.host)))) reject('反向 WS 监听端口冲突')
      ports.push({host,port})
    }
    return {selfId,name:name.trim(),enabled,connection:checked.connection,...filters(row)}
  })
  validateRoutes(rows)
  const primary=rows.find(r=>r.selfId===selected && r.enabled)
  if(!primary) bad('默认账号必须存在且已启用')
  const config=validateSingle({...base,connection:primary.connection,account:{expectedSelfId:selected}},env)
  return {...config,defaultAccount:selected,accounts:rows}
}

export function accountConfig(config,id) {
  const {accounts,defaultAccount,groupMode,...common}=config
  if(!accounts?.length) {
    if(id!=null && qqId(id)!==common.account.expectedSelfId) throw fault('INVALID_CONFIG','账号未配置')
    return common
  }
  const row=accounts.find(r=>r.selfId===qqId(id??defaultAccount) && r.enabled)
  if(!row) throw fault('INVALID_CONFIG','账号未配置或已禁用')
  return {...common,account:{expectedSelfId:row.selfId},connection:row.connection}
}

export async function loadConfig(directory, env = process.env, { create = true, file } = {}) {
  const defaults = parse(await fs.readFile(new URL('default.yaml', directory), 'utf8'))
  const target = file || new URL('config.yaml', directory)
  let created = false
  if (create && !file) {
    try { await fs.copyFile(new URL('default.yaml', directory), target, (await import('node:fs')).constants.COPYFILE_EXCL); created = true }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const input = parse(await fs.readFile(target, 'utf8'))
  if (!plain(input)) throw fault('INVALID_CONFIG', 'config.yaml 顶层必须是对象')
  return { config: validateConfig(merge(defaults, input), env), created }
}
