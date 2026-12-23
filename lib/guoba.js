import { filters, listFields } from './routing.js'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { parse, parseDocument } from 'yaml'
import { merge, validateConfig } from './config.js'
import { fault, qqId } from './util.js'

const toggle=(field,label,help)=>({field,label,component:'Switch',bottomHelpMessage:help})
const input=(field,label,help)=>({field,label,component:'Input',bottomHelpMessage:help})
const number=(field,label,max=Number.MAX_SAFE_INTEGER)=>({field,label,component:'InputNumber',componentProps:{min:1,max,precision:0}})
const select=(field,label,choices)=>({field,label,component:'Select',componentProps:{options:choices.map(([label,value])=>({label,value}))}})
// 锅巴 schema 不支持条件联动，因此正向和反向拆成两个独立列表，
// 各自只出现自己需要的字段，避免在一行里同时看到地址和监听端口。
const identity=[{...number('selfId','机器人 QQ'),required:true},input('name','账号名称'),toggle('enabled','启用账号')]
const credential=[
  input('token','连接令牌','非必填。LLBot 设置了令牌时填写，明文保存在 config.yaml。'),
  input('tokenEnv','令牌环境变量名','非必填。仅填写 LLBOT_ 开头的变量名，环境变量存在时优先于令牌。')
]
const groupFilters=listFields.map((key,i)=>input(key,['绑定群号','允许群号','屏蔽群号','屏蔽用户'][i],'多个号码用逗号分隔，留空不限制'))
const forwardRow=[...identity,input('url','正向 WS 地址','使用根路径，例如 ws://127.0.0.1:3001'),...credential,...groupFilters]
const reverseRow=[...identity,input('host','反向监听 IP','本机监听填 127.0.0.1'),
  {...number('port','反向端口',65535),required:true},
  input('path','反向路径','默认 /onebot/v11/ws，需与 LLBot 填写的一致'),...credential,...groupFilters]
const forwardKeys=new Set(forwardRow.map(s=>s.field))
const reverseKeys=new Set(reverseRow.map(s=>s.field))
// 面板只暴露常用项。超时、包上限、队列、缓存等仍可在 config.yaml 中调整。
const paths={
  enabled:['enabled'],groupMode:['groupMode'],defaultBot:['compatibility','defaultBot'],
  parseCQ:['compatibility','parseCQ'],forwardQuote:['compatibility','forwardQuote'],
  nestedForward:['compatibility','nestedForward'],allowSelfTrigger:['compatibility','allowSelfTrigger'],
  notices:['events','notices'],requests:['events','requests'],refreshSeconds:['cache','refreshSeconds'],
  transcode:['media','transcode'],localFiles:['media','localFiles'],pathMappings:['media','pathMappings'],
  debug:['logging','debug'],reconnectEnable:['connection','reconnect','enable'],
  reconnectAttempts:['connection','reconnect','maxAttempts'],reconnectDelay:['connection','reconnect','initialDelayMs']
}
const schemas=[
  toggle('enabled','启用适配器'),
  {component:'Divider',label:'连接'},
  {field:'forwardBots',label:'正向 WS 连接',component:'GSubForm',
    bottomHelpMessage:'由本插件主动连接 LLBot。填写的地址需为 OneBot 收发一体的根路径，不要用 WebUI 端口。',
    componentProps:{multiple:true,modalProps:{title:'正向 WS 连接',width:620},schemas:forwardRow}},
  {field:'reverseBots',label:'反向 WS 连接',component:'GSubForm',
    bottomHelpMessage:'由本插件监听端口，等待 LLBot 接入。必须填写令牌和机器人 QQ，端口不能与其他账号冲突。',
    componentProps:{multiple:true,modalProps:{title:'反向 WS 连接',width:620},schemas:reverseRow}},
  {...number('defaultAccount','默认账号'),bottomHelpMessage:'填写已启用的机器人 QQ。定时任务走默认账号，离线时不代发。'},
  {component:'Divider',label:'重连'},
  toggle('reconnectEnable','自动重连','关闭后断线不再自动尝试连接，需要手动执行 #LLBot重连。'),
  {...number('reconnectAttempts','重连次数',1000),componentProps:{min:0,max:1000,precision:0},
    bottomHelpMessage:'连续失败达到该次数后停止重连。0 表示不限次数。'},
  {...number('reconnectDelay','首次重连等待（毫秒）',600000),componentProps:{min:100,max:600000,precision:0},
    bottomHelpMessage:'之后按指数退避递增，上限为 connection.reconnect.maxDelayMs。'},
  {component:'Divider',label:'路由'},
  select('groupMode','同群回复',[['各账号独立','independent'],['只由被 @ 的账号或默认账号回复','single']]),
  toggle('defaultBot','接管默认 Bot'),
  {component:'Divider',label:'事件'},
  toggle('parseCQ','解析入站 CQ 码'),
  toggle('notices','接收通知'),toggle('requests','接收申请'),
  select('forwardQuote','转发带引用',[['拒绝','reject'],['引用作为首个节点','node']]),
  select('nestedForward','嵌套转发',[['拒绝嵌套','reject'],['顺序展开','flatten'],['原生节点（实验）','nodes']]),
  {component:'Divider',label:'杂项'},
  {...number('refreshSeconds','联系人刷新间隔（秒）'),componentProps:{min:0,max:86400,precision:0},bottomHelpMessage:'0 为关闭，开启时至少 30 秒'},
  toggle('transcode','本地音视频转码（需要 ffmpeg）'),
  select('localFiles','本地文件',[['内联','disabled'],['共享目录','shared']]),
  {field:'pathMappings',label:'共享路径映射',component:'GSubForm',componentProps:{multiple:true,
    modalProps:{title:'路径映射',width:540},schemas:[input('from','云崽路径'),input('to','LLBot 路径')]}},
  {...toggle('allowSelfTrigger','允许自身消息触发'),bottomHelpMessage:'可能导致机器人互相触发，默认关闭。'},
  toggle('debug','记录调用耗时'),
  {component:'Divider',label:'高级设置'},
  {field:'_advanced',label:'超时、包上限、队列和缓存',component:'Input',disabled:true,
    bottomHelpMessage:'apiTimeoutMs、heartbeatTimeoutMs、maxPayloadBytes、maxDelayMs、events 队列、cache 与 inlineLimitBytes 请在 config.yaml 中调整。'}
]
const allowed=new Set(schemas.flatMap(s=>s.field?[s.field]:[]))
const invalid=msg=>{throw fault('INVALID_CONFIG',msg)}
const id=value=>{try{return qqId(value)}catch{invalid('机器人 QQ 号无效')}}
const cleanURL=value=>{
  if(!value) return ''
  try {const u=new URL(value);if(u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash&&['ws:','wss:'].includes(u.protocol))return value}catch{}
  return ''
}
function forwardView(a){
  return {selfId:a.selfId,name:a.name??String(a.selfId),enabled:a.enabled!==false,url:cleanURL(a.url),
    token:a.token??'',tokenEnv:a.tokenEnv??'',
    ...Object.fromEntries(Object.entries(filters(a)).map(([k,v])=>[k,v.join(',')]))}
}
function reverseView(a){
  return {selfId:a.selfId,name:a.name??String(a.selfId),enabled:a.enabled!==false,host:a.host??'127.0.0.1',
    port:a.port,path:a.path??'/onebot/v11/ws',token:a.token??'',tokenEnv:a.tokenEnv??'',
    ...Object.fromEntries(Object.entries(filters(a)).map(([k,v])=>[k,v.join(',')]))}
}
// 账号列表为空时把顶层单账号连接合成一行，面板才能看到并编辑现有配置。
function effectiveRows(raw){
  if(raw.accounts.length) return raw.accounts
  const c=raw.connection
  if(raw.account?.expectedSelfId==null && !c.url && !c.token) return []
  return [{selfId:raw.account?.expectedSelfId,name:String(raw.account?.expectedSelfId??''),
    enabled:true,mode:c.mode,url:c.url,host:c.reverse?.host,port:c.reverse?.port,path:c.reverse?.path,
    token:c.token,tokenEnv:c.tokenEnv}]
}
function view(raw){
  const rows=effectiveRows(raw)
  return {
    ...Object.fromEntries(Object.entries(paths).map(([k,path])=>[k,path.reduce((obj,key)=>obj[key],raw)])),
    // 单账号 YAML 没有 defaultAccount，回落到该账号，避免面板空白和保存失败。
    defaultAccount:raw.defaultAccount??rows.find(r=>r.enabled!==false)?.selfId??null,
    forwardBots:rows.filter(a=>a.mode!=='reverse-ws').map(forwardView),
    reverseBots:rows.filter(a=>a.mode==='reverse-ws').map(reverseView)
  }
}
function checkCredential(next){
  if(typeof next.tokenEnv!=='string' || (next.tokenEnv && !/^LLBOT_[A-Za-z0-9_]+$/.test(next.tokenEnv)))
    invalid('令牌环境变量名仅接受 LLBOT_ 开头的变量名')
  if(typeof next.token!=='string' || /[\r\n]/.test(next.token)) invalid('令牌必须是不含换行的文本')
}
function applyRows(rows,mode){
  if(!Array.isArray(rows)) invalid('连接列表格式错误')
  const keys=mode==='reverse-ws'?reverseKeys:forwardKeys
  return rows.map(row=>{
    if(!row || typeof row!=='object'||Object.keys(row).some(k=>!keys.has(k))) invalid('连接字段无效')
    const next={...row,selfId:id(row.selfId),mode,token:row.token??'',tokenEnv:row.tokenEnv??''}
    next.enabled??=true
    if(!next.name) next.name=String(next.selfId)
    if(mode==='reverse-ws') {next.host||='127.0.0.1'; next.path||='/onebot/v11/ws'}
    else if(!cleanURL(next.url)) invalid('正向 WS 地址必须使用根路径且不带凭据')
    checkCredential(next)
    Object.assign(next,filters(next))
    return next
  })
}

let saving=Promise.resolve()
export function createPanel(directory,env=process.env,getRuntime){
  const file=new URL('config.yaml',directory)
  async function read(){
    const source=await readFile(new URL('default.yaml',directory),'utf8')
    const input=await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return source;throw e})
    const doc=parseDocument(input)
    if(doc.errors.length) invalid('配置文件 YAML 格式错误')
    const data=doc.toJS()
    if(!data || typeof data!=='object'||Array.isArray(data)) invalid('配置内容格式错误')
    return {doc,raw:merge(parse(source),data),source}
  }
  async function save(data,Result){
    try {
      if(!data || typeof data!=='object' || Array.isArray(data)||Object.keys(data).some(k=>!allowed.has(k))) invalid('提交的配置字段无效')
      const {doc,raw,source}=await read()
      const next={...view(raw),...data}
      if(Object.hasOwn(data,'pathMappings') && (!Array.isArray(data.pathMappings) ||
          data.pathMappings.some(x=>!x || Object.keys(x).some(k=>!['from','to'].includes(k))))) invalid('请检查路径映射')
      for(const [key,path] of Object.entries(paths)) if(Object.hasOwn(data,key)) doc.setIn(path,next[key])
      if(Object.hasOwn(data,'forwardBots')||Object.hasOwn(data,'reverseBots')) {
        const rows=[...applyRows(next.forwardBots,'forward-ws'),...applyRows(next.reverseBots,'reverse-ws')]
        if(!rows.length) invalid('请在正向或反向连接中至少保留一个账号')
        doc.set('accounts',rows)
        // 从单账号迁移过来时 YAML 没有 defaultAccount，落到第一个启用账号上。
        const current=Object.hasOwn(data,'defaultAccount')?next.defaultAccount:raw.defaultAccount
        if(current==null||current==='') {
          const first=rows.find(r=>r.enabled!==false)
          if(!first) invalid('请至少启用一个账号')
          doc.set('defaultAccount',first.selfId)
        }
      }
      if(Object.hasOwn(data,'defaultAccount'))
        doc.set('defaultAccount',next.defaultAccount==null||next.defaultAccount===''?null:id(next.defaultAccount))
      // 只把原始 YAML 的修改写回；解析环境变量后的配置永不落盘。
      const output=String(doc)
      const config=validateConfig(merge(parse(source),parse(output)),env)
      const runtime=getRuntime?.()
      const temp=new URL('.config-'+randomUUID()+'.tmp',directory)
      try {
        await writeFile(temp,output,{flag:'wx',mode:0o600})
        const commit=()=>rename(temp,file)
        if(runtime) await runtime.apply(config,commit)
        else await commit()
      } finally {await unlink(temp).catch(()=>{})}
      return Result.ok({},runtime?'配置已保存并应用':'配置已保存，重启云崽后生效')
    } catch(e){return Result.error(['INVALID_CONFIG','APPLY_FAILED'].includes(e.code)?e.message:'配置保存失败，请检查 YAML 和目录权限')}
  }
  return {
    pluginInfo:{name:'llbot-adapter',title:'LLBot 适配器',isV3:true,isV2:false,
      description:'OneBot 11 多账号、默认路由和事件配置',icon:'mdi:robot-outline',iconColor:'#455dee'},
    configInfo:{schemas,
      async getConfigData(){return view((await read()).raw)},
      setConfigData(data,{Result}){
        const task=saving.then(()=>save(data,Result))
        saving=task.catch(()=>{})
        return task
      }
    }
  }
}
