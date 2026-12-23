import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { validateConfig } from '../lib/config.js'
import { LLBot } from '../lib/compat/bot.js'
import { LLBotAdapter } from '../lib/adapter.js'
import { refreshSession } from '../lib/compat/web-session.js'
import { quiet, server, until } from './helpers.js'
import { inspect } from 'node:util'

const defaults=parse(await readFile(new URL('../config/default.yaml',import.meta.url),'utf8'))
function setup(id=11,domains=['qun.qq.com'],callback) {
  const calls=[]
  const client={connected:true,session:1,async call(k,p) {
    calls.push(k)
    await callback?.()
    return {data:k==='get_csrf_token'?{token:id}:{cookies:'mock-'+id+'-'+p.domain}}
  }}
  const bot=new LLBot(client,{config:{account:{expectedSelfId:id},compatibility:{webSessionDomains:domains}}})
  bot.uin=id
  bot.setOnline(true)
  return {bot,calls}
}
test('web sessions default off and never block ordinary contacts',async()=>{
  const {bot,calls}=setup(11,[])
  assert.equal(await refreshSession(bot),false)
  assert.equal(bot.getCookies(),'')
  assert.equal(bot.bkn,0)
  assert.equal(bot.bid,'')
  assert.equal(calls.length,0)
})
test('explicit domains require an identified account and exact icqq names',()=>{
  for(const domains of [['https://qun.qq.com'],['bad.invalid'],['qun.qq.com','qun.qq.com'],'qq.com',['qun.qq.com']]) {
    const config=structuredClone(defaults)
    config.compatibility.webSessionDomains=domains
    if(domains.length!==1 || domains[0]!=='qun.qq.com') config.account.expectedSelfId=11
    assert.throws(()=>validateConfig(config,{}),{code:'INVALID_CONFIG'})
  }
})
test('synchronous getter pairs, no implicit domain fallback, one refresh in flight',async()=>{
  const {bot,calls}=setup(11,['','qun.qq.com'])
  await Promise.all([refreshSession(bot),refreshSession(bot)])
  assert.equal(calls.length,3)
  assert.equal(bot.getCookies(),'mock-11-')
  assert.equal(bot.cookies['qun.qq.com'],bot.getCookies('qun.qq.com'))
  assert.equal(bot.getCookies('qzone.qq.com'),'')
  assert.equal(bot.getCsrfToken(),11)
  assert.equal(JSON.stringify(bot.cookies),'{}')
  assert.equal(inspect(bot,{depth:5}).includes('mock-11-'),false)
})
test('two accounts never inherit one another’s cache and old views expire',async()=>{
  const a=setup(11).bot,b=setup(12).bot
  await Promise.all([refreshSession(a),refreshSession(b)])
  const old=a.cookies
  assert.notEqual(a.getCookies('qun.qq.com'),b.getCookies('qun.qq.com'))
  a.setOnline(false)
  assert.equal(old['qun.qq.com'],'')
  assert.equal(a.getCsrfToken(),0)
  assert.equal(b.bkn,12)
})
test('a stale response cannot populate the next connection',async()=>{
  const {bot}=setup()
  const wait=refreshSession(bot)
  bot.client.session++
  assert.equal(await wait,false)
  assert.equal(bot.bkn,0)
  bot.uin=33
  assert.equal(await refreshSession(bot),false)
})
test('an unavailable capability is isolated without leaking response details',async()=>{
  const {bot}=setup(11,['qun.qq.com'],()=>{throw Error('mock-sensitive-value')})
  assert.equal(await refreshSession(bot),false)
  assert.equal(bot.bkn,0)
  assert.equal(bot.getCookies('qun.qq.com'),'')
})
test('expiry hides cached values even if scheduled refresh is delayed',async t=>{
  const {bot}=setup()
  await refreshSession(bot)
  const future=Date.now()+301000
  t.mock.method(Date,'now',()=>future)
  assert.equal(bot.bkn,0)
  assert.equal(bot.getCookies('qun.qq.com'),'')
})
test('simulated WS warms the verified host only and removes getters on shutdown',async t=>{
  const srv=await server(t,({action},respond)=>respond(({
    get_login_info:{user_id:123},get_version_info:{},get_friend_list:[],get_group_list:[],get_status:{online:true},
    get_csrf_token:{token:42},get_cookies:{cookies:'dummy'}
  })[action]))
  const root=new EventEmitter()
  const config=validateConfig({...structuredClone(defaults),enabled:true,account:{expectedSelfId:123},
    connection:{...defaults.connection,url:srv.url},compatibility:{...defaults.compatibility,webSessionDomains:['qun.qq.com']}},{})
  const adapter=new LLBotAdapter({root,loader:{async deal(){}},config,logger:quiet})
  t.after(()=>adapter.stop())
  adapter.start()
  await until(()=>root.bkn===42)
  assert.equal(root.getCookies('qun.qq.com'),'dummy')
  assert.ok(!Object.keys(root).includes('cookies'))
  await adapter.stop()
  assert.equal(root.getCookies,undefined)
  assert.equal(adapter.bot.bkn,0)
  assert.equal(adapter.webTimer,undefined)
})
