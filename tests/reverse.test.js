import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import WebSocket from 'ws'
import { LLBotAdapter } from '../lib/adapter.js'
import { OneBotClient } from '../lib/onebot/client.js'
import { connection, quiet, until } from './helpers.js'

const settings = { ...connection, mode:'reverse-ws', token:'local-demo', apiTimeoutMs:1500, reverse:{host:'127.0.0.1', port:0, path:'/onebot/v11/ws'} }
const headers = { Authorization:'Bearer local-demo', 'X-Self-ID':'123', 'X-Client-Role':'Universal' }
function peer(url, overrides={}) { return new WebSocket(url, {headers:{...headers,...overrides}}) }
async function refuse(socket) { await assert.rejects(once(socket,'open'), /Unexpected server response: 401/) }

test('reverse WS validates path, token, role, account and exclusive session, then releases its port', async t => {
  const c = new OneBotClient(settings,{logger:quiet,expectedSelfId:123})
  t.after(()=>c.stop())
  c.start()
  const [{port}] = await once(c,'listening')
  const base='ws://127.0.0.1:'+port, url=base+settings.reverse.path
  await refuse(peer(base+'/other'))
  await refuse(peer(url,{Authorization:'Bearer wrong'}))
  await refuse(peer(url,{'X-Self-ID':'999'}))
  await refuse(peer(url,{'X-Client-Role':'API'}))
  await refuse(peer(url,{Origin:'http://unrelated.local'}))
  const first=peer(url)
  await once(first,'open')
  await refuse(peer(url))
  const pending=assert.rejects(c.call('send_group_msg'),{code:'DISCONNECTED'})
  first.terminate()
  await pending
  assert.equal(c.state,'listening')
  const second=peer(url)
  await once(second,'open')
  await c.stop()
  assert.equal(c.state,'stopped')
  await assert.rejects(once(peer(url),'open'),/ECONNREFUSED/)
})

test('a reverse listener conflict stops the new adapter and restores its host hooks',async t=>{
  const owner = new OneBotClient(settings,{logger:quiet, expectedSelfId:123})
  t.after(()=>owner.stop())
  owner.start()
  const [{port}]=await once(owner,'listening')
  const deal=()=>{}, loader={deal}, root=new EventEmitter()
  const connection={...settings,reverse:{...settings.reverse,port}}
  const config={connection,account:{expectedSelfId:123},compatibility:{defaultBot:true},events:{},cache:{}}
  const a=new LLBotAdapter({config,root,loader,logger:quiet})
  t.after(()=>a.stop())
  const error=once(a.client,'listenError')
  a.start()
  assert.equal((await error)[0].code,'EADDRINUSE')
  await until(()=>loader.deal===deal)
  assert.equal(a.state,'stopped')
  assert.equal(owner.state,'listening')
})

test('reverse WS validates login even after handshake, routes notices and lets host decide requests once',async t=>{
  const events=[], actions=[], root=new EventEmitter()
  const loader={deal(e){events.push(e)}}
  for(const type of ['notice','request','message'])root.on(type,e=>loader.deal(e))
  const config={connection:settings,account:{expectedSelfId:123},compatibility:{defaultBot:true},events:{requests:true,notices:true},cache:{}}
  const a=new LLBotAdapter({config,root,loader,logger:quiet})
  t.after(()=>a.stop())
  a.start()
  const [{port}]=await once(a.client,'listening')
  const url='ws://127.0.0.1:'+port+settings.reverse.path
  function connect(user_id){
    const socket=peer(url)
    socket.on('message',raw=>{
      const p=JSON.parse(raw)
      actions.push(p)
      const data=({get_login_info:{user_id},get_group_list:[],get_friend_list:[],get_status:{online:true}})[p.action] || {}
      socket.send(JSON.stringify({status:'ok',retcode:0,echo:p.echo,data}))
    })
    return socket
  }
  await once(connect(999),'close')
  await until(()=>a.state==='listening')
  assert.equal(root[999],undefined)
  const ws=connect(123)
  await until(()=>a.state==='ready')
  const send=e=>ws.send(JSON.stringify({self_id:123,group_id:22,user_id:44,...e}))
  const req={post_type:'request',request_type:'group',sub_type:'invite',flag:'00000000001234'}
  send({...req,self_id:456})
  send(req);send(req)
  send({post_type:'notice',notice_type:'notify',sub_type:'poke',target_id:123})
  await until(()=>events.length===2)
  assert.equal(actions.some(p=>p.action.startsWith('set_')),false)
  assert.equal(events[1].operator_id,44)
  assert.equal(events[1].target_id,123)
  assert.equal(await events[0].approve(false,'测试'),true)
  assert.deepEqual(actions.at(-1).params,{flag:req.flag,sub_type:'invite',approve:false,reason:'测试'})
  await assert.rejects(root.setGroupAddRequest(req.flag,true),{code:'REQUEST_HANDLED'})
  assert.equal(actions.filter(p=>p.action==='set_group_add_request').length,1)
  ws.terminate()
  await until(()=>a.state==='listening')
  await assert.rejects(events[0].approve(true),{code:'REQUEST_EXPIRED'})
})
