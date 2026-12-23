import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { validateConfig } from '../lib/config.js'
import { LLBot } from '../lib/compat/bot.js'
import { normalizeSocial, socialKey } from '../lib/events/social.js'
import { encodeForward, makeForward } from '../lib/message/index.js'
import { quiet } from './helpers.js'

const events={notices:true,requests:true}
const config=parse(await readFile(new URL('../config/default.yaml',import.meta.url),'utf8'))
function setup(handler=()=>null){
  const calls=[]
  const client={connected:true,session:1, async call(action,params){calls.push({action,params});return {data:await handler(action,params)}}}
  const bot=new LLBot(client,{logger:quiet,config})
  bot.uin=123
  const event=(notice_type,opts={})=>normalizeSocial({post_type:'notice',notice_type,group_id:22,user_id:44,self_id:123,...opts},bot,events)
  return {bot,calls,event,group:bot.pickGroup(22),member:bot.pickMember(22,44)}
}

test('reverse config requires credentials and valid exact listener, opt-ins are off by default',()=>{
  assert.equal(config.events.requests,false)
  assert.equal(config.events.notices,false)
  const good=structuredClone(config)
  good.connection.mode='reverse-ws'
  good.connection.token='local'
  good.account.expectedSelfId='123'
  assert.equal(validateConfig(good,{}).account.expectedSelfId,123)
  for (const f of [c=>c.connection.token='',c=>c.account.expectedSelfId=null,c=>c.connection.reverse.host='bad',c=>c.connection.reverse.path='/a?secret=x',c=>c.connection.reverse.port=0,c=>c.events.requests='true',c=>c.compatibility.nestedForward='guess']) {
    const invalid=structuredClone(good);f(invalid)
    assert.throws(()=>validateConfig(invalid,{}),{code:'INVALID_CONFIG'})
  }
})
test('notice mapping includes operator, victim, role changes, self removal and pre-removal snapshot',()=>{
  const {bot,event,member,group}=setup()
  bot.gl.set(22,{group_id:22,group_name:'g'})
  assert.equal(event('group_increase',{nickname:'小北',sub_type:'invite'}).sub_type,'increase')
  assert.equal(member.nickname,'小北')
  assert.equal(event('group_admin',{sub_type:'set'}).set,true)
  assert.equal(member.is_admin,true)
  event('group_admin',{sub_type:'unset'})
  assert.equal(member.is_admin,false)
  event('group_ban',{sub_type:'ban',duration:300,user_id:123})
  assert.ok(group.mute_left>0)
  event('group_ban',{sub_type:'lift_ban',user_id:123})
  assert.equal(group.mute_left,0)
  event('group_ban',{user_id:0,duration:60})
  assert.equal(group.all_muted,true)
  const left=event('group_decrease',{operator_id:55,sub_type:'kick'})
  assert.equal(left.kicked,true)
  assert.equal(left.operator_id,55)
  assert.equal(left.member.nickname,'小北')
  assert.equal(member._info,undefined)
  event('group_decrease',{user_id:123,operator_id:55,sub_type:'kick_me'})
  assert.equal(bot.gl.size,0)
  assert.equal(bot.gml.size,0)
})
test('poke not deduplicated by time, group/private recalls keep IDs and clear only matching chat',()=>{
  const {bot,event}=setup()
  const poke=event('notify',{sub_type:'poke',target_id:123})
  assert.equal(poke.operator_id,44);assert.equal(poke.target_id,123)
  assert.equal(socialKey(poke.raw_event,events),null)
  assert.equal(socialKey(poke.raw_event,config.events),undefined)
  assert.equal(event('notify',{sub_type:'poke',target_id:44,user_id:123}),null)
  assert.equal(event('notify',{sub_type:'poke',target_id:123,group_id:0}).notice_type,'friend')
  bot.rememberMessage({group_id:22,user_id:44,message_id:'m123'})
  event('friend_recall',{group_id:undefined,message_id:'m123'})
  assert.ok(bot.messages.has('m123'))
  const recalled=event('group_recall',{operator_id:99,message_id:'m123'})
  assert.equal(recalled.user_id,44);assert.equal(recalled.operator_id,99)
  assert.equal(bot.messages.has('m123'),false)
  assert.equal(event('group_upload',{file:{id:'09',name:'demo'}}).file.fid,'09')
  assert.equal(event('friend_add',{group_id:undefined}).sub_type,'increase')
  assert.equal(bot.fl.has(44),true)
  assert.equal(event('other'),null)
})
test('friend and group applications retain opaque flags, forbid duplicate decisions and invalid actions',async()=>{
  const {bot,calls}=setup()
  const friend={post_type:'request',request_type:'friend',flag:'0.00.123',self_id:123,user_id:44}
  assert.equal(normalizeSocial(friend,bot,config.events),null)
  const e=normalizeSocial(friend,bot,events)
  assert.equal(calls.length,0)
  assert.equal(e.sub_type,'add')
  assert.equal(normalizeSocial(friend,bot,events),null)
  await assert.rejects(e.approve('yes'),{code:'INVALID_REQUEST'})
  await Promise.all([e.approve(true,'同学'),assert.rejects(e.approve(false),{code:'REQUEST_HANDLED'})])
  assert.deepEqual(calls,[{action:'set_friend_add_request',params:{flag:friend.flag,approve:true,remark:'同学'}}])
  const req=normalizeSocial({...friend,group_id:22,request_type:'group',sub_type:'add'},bot,events)
  await bot.setGroupAddRequest(req.flag,false,'不认识')
  assert.deepEqual(calls.at(-1).params,{flag:friend.flag,approve:false,reason:'不认识',sub_type:'add'})
  assert.equal(normalizeSocial({...friend,flag:''},bot,events),null)
})
test('unknown requests and missing notice subjects never authorize an operation',()=>{
  const {bot,event,calls}=setup()
  const req={post_type:'request',flag:'a',self_id:123,user_id:44,group_id:22,sub_type:'unknown'}
  for (const request_type of ['friend','group']) {
    assert.equal(normalizeSocial({...req,request_type},bot,events),null)
  }
  assert.equal(bot.requests.pending.size,0)
  assert.throws(()=>event('group_admin',{sub_type:'set',user_id:undefined,operator_id:55}),{code:'INVALID_ID'})
  assert.equal(bot.pickMember(22,55).is_admin,false)
  assert.equal(calls.length,0)
})
test('group management maps member/group/bot signatures and guards invalid writes',async()=>{
  const {bot,calls,member,group}=setup()
  await member.mute()
  assert.deepEqual(calls.at(-1),{action:'set_group_ban',params:{group_id:22,user_id:44,duration:1800}})
  await bot.setGroupBan(22,44,0)
  assert.equal(member.info.shut_up_timestamp,0)
  await assert.rejects(group.muteMember(44,-1),{code:'INVALID_DURATION'})
  await assert.rejects(group.muteAll('false'),{code:'INVALID_ARGUMENT'})
  await group.muteAll(true);assert.equal(group.all_muted,true)
  await bot.setGroupAdmin(22,44,true);assert.equal(member.is_admin,true)
  await group.setCard(44,'卡片');assert.equal(member.card,'卡片')
  await member.setTitle('头衔');assert.equal(member.info.title,'头衔')
  await group.setName('群名');assert.equal(group.name,'群名')
  await group.pokeMember(44);assert.equal(calls.at(-1).action,'group_poke')
  await bot.setGroupKick(22,44,true,'测试')
  assert.deepEqual(calls.at(-1),{action:'set_group_kick',params:{group_id:22,user_id:44,reject_add_request:true,message:'测试'}})
  assert.equal(member.is_admin,false)
  await group.quit();assert.equal(calls.at(-1).params.is_dismiss,false)
})
test('failed actions never change cached state or replay',async()=>{
  const {calls,group,member}=setup(()=>{throw new Error('denied')})
  await assert.rejects(group.setAdmin(44,true),/denied/)
  assert.equal(member.is_admin,false)
  assert.equal(calls.length,1)
})
test('group files and private files retain opaque IDs, folder listings and URLs',async()=>{
  const {calls,bot,group}=setup(action=>({
    upload_group_file:{file_id:'0009'}, upload_private_file:{file_id:'p2'},
    get_group_root_files:{folders:[{folder_id:'/10',folder_name:'sub'}],files:[{file_id:'0009',busid:42,file_size:3,file_name:'a.txt'}]},
    get_group_files_by_folder:{files:[{file_id:'f2',file_name:'sub.txt'}]},
    get_group_file_url:{url:'https://example.org/file'}
  })[action])
  const f=await group.sendFile(Buffer.from('abc'),'/','a.txt')
  assert.equal(f.fid,'0009');assert.equal(f.size,3)
  assert.equal(calls.at(-1).params.file,'base64://YWJj')
  const files=await bot.acquireGfs(22).ls()
  assert.equal(files[0].is_dir,true);assert.equal(files[1].size,3)
  assert.equal((await group.fs.download(files[1])).url,'https://example.org/file')
  assert.equal(calls.at(-1).params.busid,42)
  assert.equal((await group.fs.ls('/10'))[0].pid,'/10')
  assert.equal(await bot.pickFriend(44).sendFile(new Uint8Array([1]),'p.dat'),'p2')
  assert.equal((await group.fs.upload(Buffer.from('a'),'/sub','a')).pid,'/sub')
  assert.equal(calls.at(-1).params.folder,'/sub')
  await assert.rejects(group.fs.upload('a','/','../x'),{code:'INVALID_FILE_NAME'})
})
test('malformed folder listings reject with the adapter error code',async()=>{
  for (const listing of [null,{}, {files:[null]}, {files:{},folders:[]}, {files:[],folders:'bad'}]) {
    const {group}=setup(()=>listing)
    await assert.rejects(group.fs.ls(),{code:'INVALID_RESPONSE'})
  }
})
test('files reject missing IDs and stale session during preparation',async()=>{
  const {calls,bot,group}=setup()
  await assert.rejects(group.fs.upload(Buffer.from('a')),{code:'MISSING_FILE_ID'})
  const pending=group.fs.upload(Buffer.from('a'))
  bot.client.session++
  await assert.rejects(pending,{code:'DISCONNECTED'})
  assert.equal(calls.length,1)
})
test('voice and video media use the same bounded encoding as images',async()=>{
  const {group,calls}=setup(()=>({message_id:1234}))
  await group.sendMsg([{type:'record',file:Buffer.from('a')},{type:'video',file:'https://example.org/x.mp4'}])
  const data=calls.at(-1).params.message
  assert.equal(data[0].data.file,'base64://YQ==')
  assert.equal(data[1].data.file,'https://example.org/x.mp4')
})
test('nested forward can be flattened without losing surrounding text or emitted as experimental nodes',async()=>{
  const inner=makeForward([{message:'inner',user_id:55}])
  const outer=makeForward([{user_id:44,message:['before',inner,'after']}])
  const flat=await encodeForward(outer,{nestedForward:'flatten'})
  assert.deepEqual(flat.map(i=>i.data.content[0].data.text),['before','inner','after'])
  assert.equal(flat[1].data.uin,'55')
  const nested=await encodeForward(outer,{nestedForward:'nodes'})
  assert.equal(nested[0].data.content[1].type,'node')
  inner.nodes[0].message=outer
  await assert.rejects(encodeForward(outer,{nestedForward:'flatten'}),{code:'FORWARD_LIMIT'})
})
