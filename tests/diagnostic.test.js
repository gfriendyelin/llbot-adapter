import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeFile, readFile, mkdtemp, rm, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import WebSocket, { WebSocketServer } from 'ws'
import { diagnose, formatReport, inspectPeer } from '../lib/diagnostic.js'
import { encodeMessage } from '../lib/message/index.js'
import { LLBot } from '../lib/compat/bot.js'
import { server, connection } from './helpers.js'

const run=promisify(execFile)
const script=fileURLToPath(new URL('../scripts/doctor.js',import.meta.url))
const data={
  get_login_info:{user_id:12345678,nickname:'never-output'},
  get_status:{good:true,online:true},get_version_info:{app_name:'private-host',app_version:'untrusted'},
  can_send_image:{yes:true},can_send_record:{yes:true}
}
const config=url=>({enabled:false,account:{expectedSelfId:12345678},connection:{...connection,mode:'forward-ws',url,apiTimeoutMs:500}})
const reverse=()=>({...config(''),connection:{...connection,apiTimeoutMs:500,token:'never-output',mode:'reverse-ws',reverse:{host:'127.0.0.1',port:0,path:'/onebot'}}})
const reply=(p,respond)=>respond(data[p.action])
test('configuration-only mode never dials or starts a listener', async t=>{
  const srv=await server(t,reply)
  assert.equal((await diagnose(config(srv.url))).code,'CONFIG_OK')
  assert.equal((await diagnose(reverse(),{onListening:()=>assert.fail()})).code,'CONFIG_OK')
  assert.equal(srv.wss.clients.size,0)
  assert.equal(srv.packets.length,0)
})
test('CLI validates without modifying files and emits sanitized JSON for a single loopback session',async t=>{
  const srv=await server(t,reply)
  const dir=await mkdtemp(path.join(tmpdir(),'llbot-联调-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'test config.yaml')
  const text=JSON.stringify({connection:{url:srv.url,token:'never-output',tokenEnv:''},account:{expectedSelfId:12345678}})
  await writeFile(file,text)
  const cmd=[script,'--config',file,'--json']
  assert.equal(JSON.parse((await run(process.execPath,cmd)).stdout).code,'CONFIG_OK')
  assert.equal(srv.packets.length,0)
  const {stdout,stderr}=await run(process.execPath,[...cmd,'--connect'])
  const report=JSON.parse(stdout)
  assert.equal(report.code,'READY')
  assert.equal(report.pinned,true)
  assert.equal(stderr,'')
  assert.doesNotMatch(stdout+formatReport(report),/12345678|never-output|private-host|untrusted|127\.0\.0\.1|Bearer/)
  assert.deepEqual(srv.packets.map(p=>p.action),Object.keys(data))
  assert.ok(srv.packets.every(p=>Object.keys(p.params).length===0))
  assert.equal(await readFile(file,'utf8'),text)
  assert.deepEqual(await readdir(dir),['test config.yaml'])
})
test('invalid and missing configs and unexpected CLI args do not expose keys or paths',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'llbot-cli-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'private-path.yaml')
  const check=async(args,expected)=>{
    await assert.rejects(run(process.execPath,[script,'--json',...args]),err=>{
      assert.equal(err.code,1)
      assert.equal(JSON.parse(err.stdout).code,expected)
      assert.doesNotMatch(err.stdout+err.stderr,/never-output|private-path/)
      return true
    })
  }
  await check(['--config',file],'CONFIG_MISSING')
  assert.deepEqual(await readdir(dir),[])
  await writeFile(file,'connection: [never-output')
  await check(['--config',file],'INVALID_CONFIG')
  await check(['--token','never-output'],'BAD_ARGS')
})
test('wrong account and offline sessions stop before capability requests',async()=>{
  for(const [updates,code,n] of [
    [{get_login_info:{}},'INVALID_LOGIN',1],
    [{get_login_info:{user_id:1}},'ACCOUNT_MISMATCH',1],
    [{get_status:{online:false}},'QQ_OFFLINE',2],
    [{get_status:{online:true,good:false}},'STATUS_BAD',2],
    [{get_status:{}},'STATUS_UNKNOWN',2]
  ]){
    const actions=[]
    const report=await inspectPeer(async action=>{actions.push(action);return {data:updates[action]??data[action]}},12345678)
    assert.equal(report.code,code)
    assert.deepEqual(actions,Object.keys(data).slice(0,n))
  }
})
test('unknown and negative optional capabilities remain distinct from offline',async t=>{
  const srv=await server(t,(p,respond)=>{
    if(p.action==='can_send_record')return respond(null,{status:'failed',retcode:1404,wording:'never-output'})
    if(p.action==='can_send_image')return respond({yes:false})
    reply(p,respond)
  })
  const report=await diagnose(config(srv.url),{connect:true})
  assert.equal(report.code,'DEGRADED')
  assert.equal(report.level,'warn')
  assert.deepEqual(report.checks.slice(-2).map(c=>c.state),['no','failed'])
  assert.doesNotMatch(JSON.stringify(report),/never-output/)
})
test('auth failure and refused port are distinct, neither is retried',async()=>{
  let count=0
  const wss=new WebSocketServer({port:0,host:'127.0.0.1',verifyClient:()=>{count++;return false}})
  await once(wss,'listening')
  const c=config('ws://127.0.0.1:'+wss.address().port)
  try { assert.equal((await diagnose(c,{connect:true})).code,'WS_AUTH') }
  finally { await new Promise(r=>wss.close(r)) }
  assert.equal(count,1)
  assert.equal((await diagnose(c,{connect:true})).code,'ECONNREFUSED')
})
test('slow and policy-closed sessions fail without a second login request',async t=>{
  for(const code of ['API_TIMEOUT','WS_POLICY']){
    const srv=await server(t,(p,respond,ws)=>{if(code==='WS_POLICY')ws.close(1008,'never-output')})
    const c=config(srv.url);c.connection.apiTimeoutMs=120
    assert.equal((await diagnose(c,{connect:true})).code,code)
    assert.equal(srv.packets.length,1)
  }
})
test('reverse diagnosis releases the port on success and timeout',async()=>{
  let url
  const actions=[]
  const response=await diagnose(reverse(),{connect:true,waitMs:1500,onListening:({port})=>{
    url='ws://127.0.0.1:'+port+'/onebot'
    const ws=new WebSocket(url,{headers:{Authorization:'Bearer never-output'}})
    ws.on('message',raw=>{
      const p=JSON.parse(raw)
      actions.push(p.action)
      ws.send(JSON.stringify({status:'ok',retcode:0,echo:p.echo,data:data[p.action]}))
    })
  }})
  assert.equal(response.code,'READY')
  assert.deepEqual(actions,Object.keys(data))
  await assert.rejects(once(new WebSocket(url),'open'),/ECONNREFUSED/)
  assert.equal((await diagnose(reverse(),{connect:true,waitMs:60})).code,'WS_TIMEOUT')
})
test('rejected reverse handshake returns an actionable category, without disclosing headers',async()=>{
  const report=await diagnose(reverse(),{connect:true,waitMs:300,onListening:({port})=>{
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/onebot',{headers:{Authorization:'Bearer wrong'}})
    ws.on('error',()=>{})
  }})
  assert.equal(report.code,'WS_AUTH')
  assert.doesNotMatch(JSON.stringify(report),/wrong|never-output/)
})
test('renderer views keep exact byte boundaries, including nested segment file and ArrayBuffer',async()=>{
  const bytes=new Uint8Array([9,97,98,99,9])
  const view=bytes.subarray(1,4)
  const output=await encodeMessage([view,{type:'image',file:view,url:'https://example.org/wrong'},view.slice().buffer])
  assert.deepEqual(output.map(item=>item.data.file),Array(3).fill('base64://YWJj'))
  await assert.rejects(encodeMessage(view,{media:{inlineLimitBytes:2}}),{code:'MEDIA_TOO_LARGE'})
})
test('delayed recall during disconnection is logged without losing the caller error',async()=>{
  const warnings=[]
  const bot=new LLBot({call:async()=>{throw Object.assign(new Error('never-output'),{code:'DISCONNECTED'})}},
    {logger:{warn:msg=>warnings.push(msg)}})
  bot.pickGroup(1).recallMsg(77)
  await assert.rejects(bot.pickFriend(2).recallMsg(78),{code:'DISCONNECTED'})
  assert.equal(warnings.length,2)
  assert.doesNotMatch(warnings.join(' '),/never-output/)
})
test('inline image data URIs respect size limits and reject malformed media',async()=>{
  const image=file=>({type:'image',file})
  assert.equal((await encodeMessage(image('data:image/png;base64,YWJj')))[0].data.file,'base64://YWJj')
  await assert.rejects(encodeMessage(image('data:image/png;base64,YWJj'),{media:{inlineLimitBytes:2}}),{code:'MEDIA_TOO_LARGE'})
  for (const raw of ['data:image/png;base64,','data:image/png;base64,a==','data:text/html;base64,YQ==','data:image/svg+xml;base64,YQ==']) {
    await assert.rejects(encodeMessage(image(raw)),{code:'INVALID_MEDIA'})
  }
})
