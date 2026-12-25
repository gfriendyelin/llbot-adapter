import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { copyFile, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { parse, stringify } from 'yaml'
import { LLBot } from '../lib/compat/bot.js'
import { createPanel } from '../lib/guoba.js'
import { merge, validateConfig } from '../lib/config.js'
import { normalizeMessage } from '../lib/events/normalize.js'
import { normalizeSocial } from '../lib/events/social.js'
import { accepts } from '../lib/routing.js'
import { Runtime } from '../lib/runtime.js'
import { quiet, server, until } from './helpers.js'

const source=new URL('../config/default.yaml',import.meta.url)
const defaults=parse(await readFile(source,'utf8'))
const row=(selfId,url='ws://127.0.0.1:'+selfId)=>({selfId,url,mode:'forward-ws'})
const config=(patch={})=>validateConfig(merge(defaults,{enabled:true,defaultAccount:7777,accounts:[row(7777),row(8888)],...patch}),{})
function fake(handler,options={}) {
  const calls=[]
  const bot=new LLBot({session:0,connected:true,async call(action,params) {
    calls.push({action,params})
    return {data:await handler?.(action,params)}
  }},{config:merge(defaults,options),logger:quiet})
  bot.uin=7777
  return {bot,calls,group:bot.pickGroup(101)}
}

test('single responder honors first managed mention, explicit group assignment and no fallback',()=>{
  const packet={message_type:'group',group_id:101,user_id:42,message:[{type:'at',data:{qq:'8888'}}]}
  const c=config({groupMode:'single'})
  assert.ok(!accepts(c,7777,packet)&&accepts(c,8888,packet))
  const pinned=config({accounts:[{...row(7777),bindGroups:'101,102'},row(8888)]})
  assert.ok(accepts(pinned,7777,packet)&&!accepts(pinned,8888,packet))
  const blocked=config({accounts:[row(7777),{...row(8888),blockUsers:[42]}],groupMode:'single'})
  for(const id of [7777,8888])assert.equal(accepts(blocked,id,packet),false)
  assert.equal(accepts(blocked,8888,{...packet,message_type:'private'}),false)
})

test('invalid routing, refresh settings and enabled duplicate bindings fail validation',()=>{
  for(const change of [{groupMode:'all'},{cache:{refreshSeconds:1}},{media:{transcode:1}},
    {accounts:[{...row(7777),bindGroups:'1',blockGroups:[1]}]},
    {accounts:[{...row(7777),allowGroups:'oops'}]},
    {accounts:[{...row(7777),bindGroups:'1'},{...row(8888),bindGroups:[1]}]}])
    assert.throws(()=>config(change),{code:'INVALID_CONFIG'})
})

test('CQ input is opt-in, decodes only once and outbound text stays literal',async()=>{
  const {bot,calls}=fake(()=>({message_id:1}))
  const message='a&#91;&amp;#91;[CQ:at,qq=7777][CQ:face,id=3,text=a&#44;b][CQ:other,bad]'
  const p={post_type:'message',message_type:'private',message_id:2,user_id:88,self_id:7777,message}
  const e=await normalizeMessage(p,bot,{parseCQ:true})
  assert.equal(e.message[0].text,'a[&#91;')
  assert.equal(e.message[1].qq,7777)
  assert.equal(e.message[2].text,'a,b')
  assert.equal(e.message[3].text,'[CQ:other,bad]')
  assert.equal((await normalizeMessage(p,bot)).message[0].text,message)
  await e.reply(message)
  assert.deepEqual(calls[0].params.message,[{type:'text',data:{text:message}}])
})

test('temporary private replies retain group context but normal friends remain independent',async()=>{
  const {bot,calls}=fake(()=>({message_id:3}))
  const e=await normalizeMessage({post_type:'message',message_type:'private',sub_type:'group',
    group_id:1234,message_id:4,self_id:7777,user_id:89,message:'temp'},bot)
  await e.reply('ok',true)
  assert.equal(calls[0].action,'send_private_msg')
  assert.equal(calls[0].params.group_id,1234)
  await bot.pickFriend(89).sendMsg('normal')
  assert.equal(calls[1].params.group_id,undefined)
})

test('reaction and essence notices preserve original IDs and direction',()=>{
  const {bot}=fake()
  const base={post_type:'notice',group_id:101,self_id:7777,message_id:'0009'}
  const e=normalizeSocial({...base,notice_type:'group_msg_emoji_like',is_add:true,likes:[{emoji_id:'2'}]},bot,{notices:true})
  assert.equal(e.sub_type,'emoji_like')
  assert.equal(e.likes[0].emoji_id,'2')
  assert.equal(e.message_id,'0009')
  const d=normalizeSocial({...base,notice_type:'essence',sender_id:123,operator_id:55,sub_type:'delete'},bot,{notices:true})
  assert.equal(d.set,false)
  assert.equal(d.user_id,123)
})

test('history and nested forward content retain reply IDs without publishing new events',async()=>{
  const {group,calls}=fake(()=>({messages:[{message_id:'010',message:[{type:'reply',data:{id:'001'}},
    {type:'forward',data:{id:'F',content:[{content:'hello'}]}}]}]}))
  const [r]=await group.getChatHistory(9,8,true)
  assert.deepEqual(calls[0].params,{group_id:101,message_seq:9,count:8,reverseOrder:true})
  assert.equal(r.source.message_id,'001')
  assert.equal(r.message[0].content[0].message[0].text,'hello')
  await assert.rejects(group.getChatHistory(0,200),{code:'INVALID_ARGUMENT'})
  assert.equal(calls.length,1)
})

test('history rejects mismatched accounts and malformed responses',async()=>{
  for(const data of [{messages:[{self_id:9999,message:'test'}]},{messages:[{group_id:102,message:'test'}]},null,{messages:[{}]}]) {
    const {group}=fake(()=>data)
    await assert.rejects(group.getChatHistory(),{code:'INVALID_RESPONSE'})
  }
})

test('custom forward metadata and quote fallback create exactly one action',async()=>{
  const {group,calls}=fake(()=>({message_id:12}),{compatibility:{forwardQuote:'node'}})
  const msg=group.makeForwardMsg([{message:'test'}],{title:'Title',summary:'2 items',prompt:'Preview',news:['note']})
  await group.sendMsg(msg,{message_id:'010'})
  assert.equal(calls.length,1)
  const p=calls[0].params
  assert.equal(p.source,'Title')
  assert.equal(p.prompt,'Preview')
  assert.deepEqual(p.news,[{text:'note'}])
  assert.deepEqual(p.messages[0],{type:'node',data:{id:'010'}})
  const strict=fake()
  await assert.rejects(strict.group.sendMsg(msg,123),{code:'UNSUPPORTED_FORWARD_QUOTE'})
  assert.equal(strict.calls.length,0)
})

test('profile mutations and contact helpers use explicit parameters',async()=>{
  const {bot,calls,group}=fake()
  await bot.setNickname('bot')
  await bot.setSignature('note')
  await bot.setAvatar(Buffer.from('img'))
  await group.pickMember(123).thumbUp(3)
  await bot.setMsgEmojiLike(-1,'009',false)
  assert.deepEqual(calls.map(c=>c.action),['set_qq_profile','set_qq_profile','set_qq_avatar','send_like','set_msg_emoji_like'])
  assert.deepEqual(calls[1].params,{personal_note:'note'})
  assert.deepEqual(calls[4].params,{message_id:-1,emoji_id:'009',set:false})
  await assert.rejects(bot.sendLike(1,11),{code:'INVALID_ARGUMENT'})
  await assert.rejects(group.announce(''),{code:'INVALID_ARGUMENT'})
})

test('failed file lookup never submits a mutation and upload reports completion only on success',async()=>{
  const {group,calls}=fake(action=>action==='get_group_root_files'?{files:[]}:null)
  for(const mutate of [()=>group.fs.rename('missing','foo'),()=>group.fs.move('missing'),()=>group.fs.rm('missing')])
    await assert.rejects(mutate(),{code:'FILE_NOT_FOUND'})
  assert.ok(calls.every(r=>r.action==='get_group_root_files'))
  const progress=[]
  await assert.rejects(group.fs.upload(Buffer.from('a'),'/','x',p=>progress.push(p)),{code:'MISSING_FILE_ID'})
  assert.deepEqual(progress,['0.00','50.00'])
})

test('saveAs requires an explicit origin, refuses overwrite, and removes partial downloads',async t=>{
  const http=createServer((req,res)=>{res.write('abc');res.end('def')})
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  t.after(()=>{http.closeAllConnections();http.close()})
  const origin='http://127.0.0.1:'+http.address().port
  const {group}=fake(()=>({url:origin+'/file'}))
  const folder=await mkdtemp(join(tmpdir(),'rc-save-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const path=join(folder,'demo.txt')
  await assert.rejects(group.fs.saveAs('f',path),{code:'UNTRUSTED_ORIGIN'})
  await assert.rejects(group.fs.saveAs('f',path,{allowedOrigins:[origin],maxBytes:2}),{code:'MEDIA_TOO_LARGE'})
  assert.deepEqual(await readdir(folder),[])
  assert.equal((await group.fs.saveAs('f',path,{allowedOrigins:[origin]})).bytes,6)
  await assert.rejects(group.fs.saveAs('f',path,{allowedOrigins:[origin]}),{code:'EEXIST'})
  assert.equal(await readFile(path,'utf8'),'abcdef')
})

async function runtimeFixture(t,deal=async()=>{}) {
  const mock=id=>server(t,({action},respond)=>respond(({get_login_info:{user_id:id},get_version_info:{},
    get_group_list:[],get_friend_list:[],get_status:{online:true},send_group_msg:{message_id:1},send_private_msg:{message_id:2}})[action]))
  const first=await mock(7777),other=await mock(8888),wrong=await mock(9999)
  const root=new EventEmitter(),loader={deal}
  const runtime=new Runtime({root,loader,globals:{Bot:root},logger:quiet})
  t.after(()=>runtime.stop())
  const rows=[row(7777,first.url),row(8888,other.url)]
  const base={enabled:true,defaultAccount:7777,accounts:rows}
  runtime.start(config(base))
  await until(()=>runtime.sessions().every(a=>a.state==='ready'))
  return {root,runtime,rows,wrong,first,base}
}

test('real Guoba save applies to a running pool and wrong identity restores disk and routes',async t=>{
  const {root,runtime,rows,wrong,base}=await runtimeFixture(t)
  const dir=await mkdtemp(join(tmpdir(),'rc-runtime-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const folder=pathToFileURL(dir+sep)
  await copyFile(source,new URL('default.yaml',folder))
  const file=new URL('config.yaml',folder)
  await writeFile(file,stringify(base))
  const panel=createPanel(folder,{},()=>runtime).configInfo
  const Result={ok:()=>true,error:()=>false}
  const save=patch=>panel.setConfigData(patch,{Result})
  assert.ok(await save({defaultAccount:8888,groupMode:'single'}))
  const stored=await readFile(file,'utf8')
  assert.equal(root.uin,8888)
  const held=root[7777]
  assert.equal(await save({accounts:[rows[0],row(8888,wrong.url)]}),false)
  await until(()=>runtime.current.get().state==='ready')
  assert.equal(root.uin,8888)
  assert.equal(root[7777],held)
  assert.equal(await readFile(file,'utf8'),stored)
  assert.deepEqual((await readdir(dir)).sort(),['config.yaml','default.yaml'])
  await root.sendGroupMsg(123,'after recovery')
  assert.ok(await save({enabled:false}))
  assert.equal(root.uin,undefined)
  assert.ok(await save({enabled:true}))
  assert.equal(root.uin,8888)
})

test('occupied reverse port rolls back changed account and keeps the healthy session',async t=>{
  const {runtime,rows,first,root}=await runtimeFixture(t)
  const prev=root[7777]
  const taken=Number(new URL(first.url).port)
  await assert.rejects(runtime.apply(config({accounts:[rows[0],{selfId:8888,mode:'reverse-ws',port:taken,token:'test'}]})),{code:'APPLY_FAILED'})
  await until(()=>runtime.current.get(8888).state==='ready')
  assert.equal(prev,root[7777])
  assert.equal(root[8888].uin,8888)
})

test('failed persistence reverts the selected account, serial reload can subsequently succeed',async t=>{
  const {runtime,root,base}=await runtimeFixture(t)
  const next=config({...base,defaultAccount:8888})
  await assert.rejects(runtime.apply(next,async()=>{throw Error('disk full')}),/disk full/)
  assert.equal(root.uin,7777)
  await runtime.apply(next)
  assert.equal(root.uin,8888)
})

test('full-mode candidates stay silent before commit and failed persistence keeps the old route',async t=>{
  const {runtime,root,first,base}=await runtimeFixture(t)
  const single=validateConfig(merge(defaults,{enabled:true,defaultAccount:null,accounts:[],
    connection:{url:first.url},account:{expectedSelfId:7777}}),{})
  const system=[]
  root.on('system.online',event=>system.push(event))
  await assert.rejects(runtime.apply(single,async()=>{
    assert.deepEqual(system,[])
    throw Error('disk full')
  }),/disk full/)
  assert.equal(root.uin,7777)
  assert.equal(runtime.current.config.accounts.length,2)
  assert.deepEqual(system,[])
  await runtime.apply(single)
  assert.equal(root.uin,7777)
  assert.deepEqual(runtime.current.config.accounts,[])
  assert.equal(system.length,1)
})

test('single and multi hot transitions restore host on shutdown and clear refresh timers',async t=>{
  const {runtime,root,first}=await runtimeFixture(t)
  await runtime.apply(validateConfig(merge(defaults,{enabled:true,connection:{url:first.url},
    account:{expectedSelfId:7777},cache:{refreshSeconds:30}}),{}))
  assert.equal(root[8888],undefined)
  assert.equal(root.uin,7777)
  assert.ok(runtime.current.refreshTimer)
  await runtime.stop()
  assert.equal(root.uin,undefined)
  assert.equal(root[7777],undefined)
})

test('Guoba exposed fields round-trip in nested YAML, YAML-only settings stay untouched',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rc-options-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const folder=pathToFileURL(dir+sep)
  await copyFile(source,new URL('default.yaml',folder))
  const file=new URL('config.yaml',folder)
  await writeFile(file,stringify({enabled:true,defaultAccount:7777,
    accounts:[{selfId:7777,mode:'forward-ws',url:'ws://127.0.0.1:3001'}],
    connection:{apiTimeoutMs:12345,reconnect:{initialDelayMs:1500,maxDelayMs:20000}},
    events:{concurrency:6},cache:{memberTtlMs:60000}}))
  const panel=createPanel(folder,{}).configInfo
  const Result={ok:()=>true,error:()=>false}
  const form=await panel.getConfigData()
  const update={...form,refreshSeconds:60,localFiles:'shared',pathMappings:[{from:'/a',to:'/b'}],
    debug:true,forwardQuote:'node',reconnectEnable:false,reconnectAttempts:3,reconnectDelay:2000}
  assert.equal(await panel.setConfigData(update,{Result}),true)
  const saved=await panel.getConfigData()
  assert.deepEqual(saved,update)
  const yaml=parse(await readFile(file,'utf8'))
  // 面板不再暴露的项保留 YAML 原值，不被默认值覆盖。
  assert.equal(yaml.connection.apiTimeoutMs,12345)
  assert.equal(yaml.connection.reconnect.maxDelayMs,20000)
  assert.equal(yaml.events.concurrency,6)
  assert.equal(yaml.cache.memberTtlMs,60000)
  // 面板暴露的项写入嵌套路径。
  assert.equal(yaml.cache.refreshSeconds,60)
  assert.equal(yaml.media.localFiles,'shared')
  assert.equal(yaml.connection.reconnect.enable,false)
  assert.equal(yaml.connection.reconnect.maxAttempts,3)
  assert.equal(yaml.connection.reconnect.initialDelayMs,2000)
  // 已移除的字段提交时应被拒绝，且不改动文件。
  const before=await readFile(file,'utf8')
  assert.equal(await panel.setConfigData({concurrency:99},{Result}),false)
  assert.equal(await panel.setConfigData({single_token:'x'},{Result}),false)
  assert.equal(await readFile(file,'utf8'),before)
  assert.deepEqual(await panel.getConfigData(),saved)
})

test('uncommitted accounts hold queued events and cannot send until persistence succeeds',async t=>{
  const {runtime,root,base}=await runtimeFixture(t)
  const events=[]
  root.on('message',e=>events.push(e.message_id))
  let checked=false
  await runtime.apply(config({...base,compatibility:{parseCQ:true}}),async()=>{
    const pending=runtime.current.get()
    pending.receive({post_type:'message',message_type:'private',user_id:120,self_id:7777,message_id:101,message:'test'})
    assert.equal(pending.status().queued,1)
    await assert.rejects(root.sendPrivateMsg(120,'early'),{code:'ACCOUNT_NOT_READY'})
    assert.deepEqual(events,[])
    checked=true
  })
  assert.ok(checked)
  await until(()=>events.length)
  assert.deepEqual(events,[101])
})

test('CQ mentions follow single-account selection even with a string payload',()=>{
  const c=config({groupMode:'single',compatibility:{parseCQ:true}})
  const p={message_type:'group',group_id:101,user_id:42,message:'[CQ:at,qq=8888]ping'}
  assert.equal(accepts(c,7777,p),false)
  assert.equal(accepts(c,8888,p),true)
})

test('API reports count failures without exposing messages, credentials or params',async t=>{
  const {runtime}=await runtimeFixture(t)
  const adapter=runtime.current.get()
  const before=adapter.status().metrics
  await assert.rejects(adapter.bot.llbot.call('invalid action',{text:'sensitive'}))
  const m=adapter.status().metrics
  assert.equal(m.errors,before.errors+1)
  assert.equal(m.lastError,'INVALID_ACTION')
  assert.ok(m.errorRate>0)
  assert.doesNotMatch(JSON.stringify(m),/sensitive|token|invalid action/)
})

test('two accounts receive bursts in order and reply once per event despite overlapping message IDs',async t=>{
  const count=64
  const seen=new Map([[7777,[]],[8888,[]]])
  const replies=new Map([[7777,0],[8888,0]])
  const {runtime,root}=await runtimeFixture(t,async e=>{
    seen.get(e.self_id).push(e.message_id)
    await new Promise(resolve=>setImmediate(resolve))
    if(root.uin!==e.self_id) throw Error('cross-account routing')
    await e.reply('ack')
    replies.set(e.self_id,replies.get(e.self_id)+1)
  })
  root.on('message',e=>runtime.options.loader.deal(e))
  for(let i=1;i<=count;i++) for(const self_id of seen.keys()) {
    const packet={post_type:'message',message_type:'private',user_id:1234,self_id,message_id:i,message:'burst'}
    const a=runtime.current.get(self_id)
    a.receive(packet)
    a.receive({...packet})
  }
  for(const adapter of runtime.sessions()) {
    await adapter.queue.idle()
    await until(()=>replies.get(adapter.bot.uin)===count)
    assert.equal(adapter.status().metrics.sent,count)
    assert.equal(adapter.status().pending,0)
    assert.deepEqual(seen.get(adapter.bot.uin),Array.from({length:count},(_,i)=>i+1))
  }
})

test('a rejected config keeps the same file, no token or private settings in panel errors',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rc-refuse-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const folder=pathToFileURL(dir+sep)
  await copyFile(source,new URL('default.yaml',folder))
  const panel=createPanel(folder,{}).configInfo
  const Result={ok:()=>true,error:message=>message}
  const result=await panel.setConfigData({pathMappings:[{from:'/a',to:'/b',token:'secret'}]},{Result})
  assert.equal(typeof result,'string')
  assert.doesNotMatch(result,/secret/)
  assert.deepEqual(await readdir(folder),['default.yaml'])
})
