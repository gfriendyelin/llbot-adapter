import test from 'node:test'
import assert from 'node:assert/strict'
import { LLBot } from '../lib/compat/bot.js'
import { normalizeMessage } from '../lib/events/normalize.js'
import { normalizeSocial } from '../lib/events/social.js'

function setup(responses={},limit=50) {
  const calls=[]
  const bot=new LLBot({session:1,async call(action,params) {
    calls.push([action,params])
    const data=responses[action]
    if(data instanceof Error) throw data
    return {data}
  }},{config:{cache:{messageLimit:limit}},logger:{warn(){}}})
  bot.uin=10001
  const g=bot.pickGroup(22), f=bot.pickFriend(44), m=g.pickMember(44)
  const incoming=(id,details={})=>normalizeMessage({post_type:'message',self_id:bot.uin,message_type:'group',
    user_id:44,group_id:22,message_id:id,time:100,sender:{role:'member'},message:'hi',...details},bot)
  return {bot,calls,g,f,m,incoming}
}
test('icqq group mute defaults to 600 but member and client default to 1800, all resolve void',async()=>{
  const {bot,calls,g,m}=setup()
  assert.equal(await g.muteMember(44),undefined)
  assert.equal(await m.mute(),undefined)
  assert.equal(await bot.setGroupBan(22,44),undefined)
  await g.muteMember(44,0)
  assert.deepEqual(calls.map(c=>c[1].duration),[600,1800,1800,0])
  assert.equal(m.mute_left,0)
})
test('icqq contact aliases, strict checks and member conversion stay on the source account',()=>{
  const {bot,g,f,m}=setup()
  assert.throws(()=>bot.pickGroup(22,true),{code:'GROUP_NOT_FOUND'})
  assert.throws(()=>m.asFriend(true),{code:'FRIEND_NOT_FOUND'})
  assert.throws(()=>f.asMember(22,true),{code:'MEMBER_NOT_FOUND'})
  bot.gl.set(22,{group_id:22})
  bot.fl.set(44,{user_id:44,sex:'female',class_id:5,class_name:'demo'})
  bot.rememberMember(22,{user_id:44,title:'test',shut_up_timestamp:Math.floor(Date.now()/1000)+60})
  assert.equal(bot.pickGroup(22,true),g)
  assert.equal(f.asMember(g.gid,true),m)
  assert.equal(m.asFriend(true),f)
  assert.equal(m.group,g)
  assert.deepEqual([m.gid,m.uid,m.title,f.uid,f.sex,f.class_id,f.class_name],[22,44,'test',44,'female',5,'demo'])
  assert.ok(m.mute_left>0)
  bot.forgetMember(22,44)
  assert.throws(()=>g.pickMember(44,true),{code:'MEMBER_NOT_FOUND'})
})
test('icqq group getFileUrl returns a string, not a file stat',async()=>{
  const {g,calls}=setup({get_group_file_url:{url:'https://mock.invalid/test'}})
  assert.equal(await g.getFileUrl('opaque'),'https://mock.invalid/test')
  assert.deepEqual(calls,[['get_group_file_url',{group_id:22,file_id:'opaque'}]])
  await assert.rejects(setup().g.getFileUrl('bad'),{code:'INVALID_RESPONSE'})
})
test('icqq simple profiles check the user before exposing fields',async()=>{
  const {f,m}=setup({get_stranger_info:{user_id:'44',nickname:'user',sex:'male',age:20,country:'a',city:'b'}})
  const info=await f.getSimpleInfo()
  assert.deepEqual(info,{user_id:44,nickname:'user',sex:'male',age:20,area:'a b'})
  assert.deepEqual(await m.getSimpleInfo(),info)
  await assert.rejects(setup({get_stranger_info:{user_id:45,nickname:'other'}}).f.getSimpleInfo(),{code:'INVALID_RESPONSE'})
})
test('icqq group reads resolve sequence to the exact inbound message id',async()=>{
  const {g,incoming,calls,bot}=setup()
  assert.equal((await incoming(1004,{message_seq:10})).seq,10)
  await incoming(1005,{message_seq:11})
  await incoming(1006,{group_id:23,message_seq:10})
  bot.rememberMessage({message_id:7707,group_id:22})
  await g.markRead(10)
  await g.markRead()
  await assert.rejects(g.markRead(99),{code:'READ_TARGET_UNKNOWN'})
  await bot.reportReaded('1004')
  assert.deepEqual(calls.map(c=>c[1].message_id),[1004,1005,'1004'])
  assert.ok(calls.every(c=>c[0]==='mark_msg_as_read'))
})
test('icqq private reads separate timestamps and temporary sessions',async()=>{
  const {f,incoming,calls}=setup()
  await incoming(91,{message_type:'private',group_id:undefined,time:110})
  await incoming(92,{message_type:'private',group_id:undefined,time:150})
  const temp=await incoming(93,{message_type:'private',sub_type:'group',time:180})
  await f.markRead(140)
  await f.markRead()
  await temp.friend.markRead()
  assert.deepEqual(calls.map(c=>c[1].message_id),[91,92,93])
})
test('icqq reads never reuse evicted, recalled or previous session message ids',async()=>{
  const {g,incoming,calls,bot}=setup({},1)
  await incoming(404,{message_seq:5})
  await incoming(405,{message_seq:6})
  await assert.rejects(g.markRead(5),{code:'READ_TARGET_UNKNOWN'})
  normalizeSocial({post_type:'notice',notice_type:'group_recall',self_id:bot.uin,group_id:22,user_id:44,message_id:405},bot,{notices:true})
  await assert.rejects(g.markRead(),{code:'READ_TARGET_UNKNOWN'})
  await incoming(406)
  bot.client.session++
  await assert.rejects(g.markRead(),{code:'READ_TARGET_UNKNOWN'})
  assert.equal(calls.length,0)
})
test('icqq group quota keeps zero and rejects unknown values',async()=>{
  const {g}=setup({get_group_at_all_remain:{remain_at_all_count_for_group:10,remain_at_all_count_for_uin:0}})
  assert.equal(await g.getAtAllRemainder(),0)
  await assert.rejects(setup().g.getAtAllRemainder(),{code:'INVALID_RESPONSE'})
})
test('icqq group avatar uses group portrait, refuses stale sessions',async()=>{
  const {g,calls,bot}=setup()
  assert.equal(await g.setAvatar(Buffer.from('a')),undefined)
  assert.deepEqual(calls,[['set_group_portrait',{group_id:22,file:'base64://YQ=='}]])
  const pending=g.setAvatar(Buffer.from('b'))
  bot.client.session++
  await assert.rejects(pending,{code:'DISCONNECTED'})
  assert.equal(calls.length,1)
})
test('icqq OCR has wordslist, polygon and text conversion',async()=>{
  const {bot,calls}=setup({ocr_image:{language:'zh',texts:[
    {text:'你好',confidence:96,coordinates:[{x:2,y:9}]},{text:'!',confidence:100,coordinates:[]}]}})
  const result=await bot.imageOcr(Buffer.from('abc'))
  assert.equal(String(result),'你好!')
  assert.equal(result.language,'zh')
  assert.deepEqual(result.wordslist[0],{words:'你好',confidence:96,polygon:[{x:2,y:9}]})
  assert.deepEqual(calls,[['ocr_image',{image:'base64://YWJj'}]])
  await assert.rejects(setup().bot.imageOcr(Buffer.from('abc')),{code:'INVALID_RESPONSE'})
})
test('icqq status changes require valid enums and successful ACK',async()=>{
  const responses={}
  const {bot,calls}=setup(responses)
  bot.setOnline(true)
  assert.equal(await bot.setOnlineStatus(31),true)
  assert.deepEqual(calls[0],['set_online_status',{status:31,ext_status:0,battery_status:0}])
  await assert.rejects(bot.setOnlineStatus(1),{code:'INVALID_ARGUMENT'})
  responses.set_online_status=Error('failed')
  await assert.rejects(bot.setOnlineStatus(41),/failed/)
  assert.equal(bot.online_status,31)
  assert.equal(calls.length,2)
})
test('icqq system message queries cannot grant new approval rights',async()=>{
  const {bot,calls}=setup({get_group_system_msg:{invited_requests:[{checked:false,request_id:111,invitor_uin:44,group_id:22}],
    join_requests:[{checked:true},{checked:false,request_id:222,requester_uin:45,group_id:22}]}})
  const [invite,join]=await bot.getSystemMsg()
  assert.deepEqual([invite.user_id,invite.sub_type,join.user_id,join.sub_type],[44,'invite',45,'add'])
  await assert.rejects(invite.approve(true),{code:'REQUEST_EXPIRED'})
  assert.equal(bot.requests.pending.size,0)
  assert.equal(calls.length,1)
})
test('icqq system message and received event share a single decision',async()=>{
  const {bot,calls}=setup({get_group_system_msg:{invited_requests:[],
    join_requests:[{checked:false,request_id:222,requester_uin:45,group_id:22}]}})
  const event=normalizeSocial({self_id:bot.uin,post_type:'request',request_type:'group',sub_type:'add',
    user_id:45,group_id:22,flag:'22|222|1|0'},bot,{requests:true})
  const [row]=await bot.getSystemMsg()
  await row.approve(false,'test')
  await assert.rejects(event.approve(),{code:'REQUEST_HANDLED'})
  assert.equal(calls[1][1].flag,event.flag)
  assert.equal(calls.length,2)
})
test('icqq message object recall accepts real IDs only and checks the conversation',async()=>{
  const {g,calls}=setup()
  assert.equal(await g.recallMsg({group_id:22,message_id:77}),true)
  await assert.rejects(g.recallMsg({group_id:23,message_id:77}),{code:'INVALID_ARGUMENT'})
  await assert.rejects(g.recallMsg(77,123),{code:'UNSUPPORTED_RECALL'})
  assert.deepEqual(calls,[['delete_msg',{message_id:77}]])
})
test('icqq client history selects a scoped conversation without forging IDs',async()=>{
  const {bot,calls,incoming}=setup({get_group_msg_history:{messages:[]},get_friend_msg_history:{messages:[]}})
  await incoming(91,{message_seq:18})
  await incoming(92,{message_type:'private',group_id:undefined,message_seq:19})
  await bot.getChatHistory(91,2)
  await bot.getChatHistory('92')
  assert.equal(calls[0][1].group_id,22)
  assert.equal(calls[1][1].user_id,44)
  assert.deepEqual(calls.map(c=>c[1].message_seq),[18,19])
  const invalid=setup({get_msg:{message_id:11,group_id:22,message:'no sequence'}})
  await assert.rejects(invalid.bot.getChatHistory(11),{code:'HISTORY_POSITION_UNKNOWN'})
  assert.deepEqual(invalid.calls.map(c=>c[0]),['get_msg'])
})
test('icqq sign returns a result object after successful response',async()=>{
  const {bot,g}=setup()
  assert.deepEqual(await g.sign(),{result:0})
  assert.deepEqual(await bot.sendGroupSign(22),{result:0})
})
test('icqq contact lists stay cached by default and refresh groups when requested',async()=>{
  const {bot,calls}=setup({get_group_list:[{group_id:'22',group_name:'group'}]})
  assert.equal(bot.getFriendList(),bot.fl)
  assert.equal(bot.getGroupList(),bot.gl)
  assert.equal(calls.length,0)
  const refreshed=await bot.getGroupList(true)
  assert.equal(refreshed,bot.gl)
  assert.deepEqual(calls,[['get_group_list',{no_cache:true}]])
  assert.equal(bot.gl.get(22).group_name,'group')
})
test('icqq group file mv, rename and rm resolve void and recheck real file ids',async()=>{
  const {bot,g,calls}=setup({get_group_root_files:{folders:[],files:[{file_id:'001',file_name:'a',busid:1}]}})
  assert.equal(g.fs.client,bot)
  assert.equal(await g.fs.mv('001','folder'),undefined)
  assert.equal(await g.fs.rename('001','b'),undefined)
  assert.equal(await g.fs.rm('001'),undefined)
  assert.deepEqual(calls.filter(([name])=>!name.startsWith('get_')).map(([name])=>name),
    ['move_group_file','rename_group_file','delete_group_file'])
  await assert.rejects(g.fs.mv('001'),{code:'INVALID_ARGUMENT'})
})
test('icqq signature and bot avatar preserve their return types',async()=>{
  const {bot,calls}=setup({get_stranger_info:{user_id:10001,long_nick:'note'}})
  assert.equal(await bot.getSignature(),'note')
  assert.equal(await bot.setSignature(),true)
  assert.equal(calls[1][1].personal_note,'')
  assert.equal(await bot.setAvatar(Buffer.from('a')),undefined)
  await assert.rejects(setup({get_stranger_info:{user_id:10002,long_nick:'note'}}).bot.getSignature(),{code:'INVALID_RESPONSE'})
})
test('icqq private history rejects group records and mismatched peers',async()=>{
  for(const row of [{user_id:45},{group_id:22},{user_id:10001,target_id:45}]) {
    const {f}=setup({get_friend_msg_history:{messages:[{...row,message:'test'}]}})
    await assert.rejects(f.getChatHistory(),{code:'INVALID_RESPONSE'})
  }
})
