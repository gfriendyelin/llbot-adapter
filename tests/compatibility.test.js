import test from 'node:test'
import assert from 'node:assert/strict'
import { LLBot } from '../lib/compat/bot.js'
import { normalizeSocial } from '../lib/events/social.js'
import { normalizeMessage } from '../lib/events/normalize.js'
import { encodeMessage } from '../lib/message/index.js'

function setup(values={}) {
  const calls=[]
  const bot=new LLBot({session:1,async call(k,p){
    calls.push([k,p])
    if(values[k] instanceof Error) throw values[k]
    return {data:values[k]??null}
  }},{logger:{warn(){}}})
  bot.uin=111
  bot.fl.set(33,{user_id:33,nickname:'Bob'})
  bot.gl.set(22,{group_id:22,group_name:'test'})
  const group=bot.pickGroup(22),friend=bot.pickFriend(33),member=group.pickMember(33)
  const receive=p=>normalizeSocial({self_id:111,post_type:'notice',group_id:22,user_id:33,...p},bot,{requests:true,notices:true})
  return {bot,group,friend,member,calls,receive}
}
test('system queries include pending friends without replay or duplicate approval',async()=>{
  const {bot,receive}=setup({get_group_system_msg:{join_requests:[],invited_requests:[]}})
  const event=receive({post_type:'request',request_type:'friend',flag:'p1',comment:'test'})
  const [row]=await bot.getSystemMsg()
  assert.equal(row.comment,'test')
  await row.approve(false)
  await assert.rejects(event.approve(),{code:'REQUEST_HANDLED'})
  assert.deepEqual(await bot.getSystemMsg(),[])
})
test('same-account group file forwarding preserves IDs, ignores user URLs and rejects stale scopes',async()=>{
  const {bot,group,calls}=setup({get_group_root_files:{files:[{file_id:'id',file_name:'demo',busid:2}]},
    get_group_file_url:{url:'https://mock.invalid/file'},upload_group_file:{file_id:'new'}})
  const file=await group.fs.stat('id')
  file.url='https://not-used.invalid/a'
  const target=bot.pickGroup(23)
  const copy=await target.fs.forward(file,'dir')
  assert.equal(copy.fid,'new')
  assert.equal(calls.at(-1)[1].file,'https://mock.invalid/file')
  assert.equal(calls.at(-1)[1].group_id,23)
  assert.equal(calls.at(-1)[1].folder,'dir')
  await assert.rejects(setup().group.fs.forward(file),{code:'INVALID_ARGUMENT'})
  bot.client.session++
  await assert.rejects(group.fs.forward(file),{code:'INVALID_ARGUMENT'})
})
test('private file forwarding uses only protocol links and validates their scheme',async()=>{
  const response={get_file:{file_name:'sample'},get_private_file_url:{url:'https://mock.invalid/demo'},
    upload_private_file:{file_id:'p1'},upload_group_file:{file_id:'g1'}}
  const {group,friend,calls}=setup(response)
  assert.equal(await friend.forwardFile('id'),'p1')
  assert.equal((await group.fs.forwardOfflineFile('id')).fid,'g1')
  response.get_private_file_url.url='file:///private'
  await assert.rejects(friend.forwardFile('id'),{code:'INVALID_RESPONSE'})
  assert.equal(calls.filter(c=>c[0].startsWith('upload_')).length,2)
})
test('account user and group listeners match once and can be disposed',()=>{
  const {bot}=setup(), seen=[]
  const stop=bot.group(22)(e=>seen.push(e.group_id))
  const end=bot.user(33)(e=>seen.push(e.user_id))
  bot.on('message.group',e=>seen.push(e.self_id))
  bot.em('message.group.normal',{group_id:22,user_id:33})
  stop()
  bot.em('message.group.normal',{group_id:22,user_id:44})
  end()
  assert.deepEqual(seen,[22,33,111,111])
})
test('LLBot 1.3.0 registry dispatches exactly once or reports the four upstream limitations',async()=>{
  const {bot,calls}=setup()
  const entries=bot.llbot.listActions()
  assert.equal(entries.length,121)
  for(const item of entries) {
    const {name}=item
    assert.equal(item,bot.llbot.describe(name))
    const n=calls.length
    if(!item.available) {
      await assert.rejects(bot.llbot.actions[name](),{code:'UNSUPPORTED_ACTION'})
      assert.equal(calls.length,n)
    } else {
      await bot.llbot.actions[name]({test:true})
      assert.deepEqual(calls[n],[name,{test:true}])
    }
  }
  assert.equal(calls.length,117)
  assert.equal(bot.llbot.actions.constructor,undefined)
  assert.equal(bot.llbot.describe('unknown'),undefined)
  await assert.rejects(bot.llbot.actions.get_status([]),{code:'INVALID_ARGUMENT'})
})
test('contact actions bind destinations and reject overrides before any writes',async()=>{
  const {group,friend,member,calls}=setup()
  await group.llbot.actions.get_group_album_list()
  await friend.llbot.actions.get_profile_like_count()
  await member.llbot.actions.get_group_member_info()
  assert.deepEqual(calls.map(c=>c[1]),[{group_id:22},{user_id:33},{group_id:22,user_id:33}])
  await assert.rejects(group.llbot.actions.set_group_name({group_id:77}),{code:'INVALID_ARGUMENT'})
  await assert.rejects(friend.llbot.actions.send_private_msg({group_id:22}),{code:'INVALID_ARGUMENT'})
  assert.equal(calls.length,3)
  assert.equal(member.llbot.actions.set_group_name,undefined)
})
test('friend categories and remarks stay in the right account',async()=>{
  const {bot,friend}=setup({get_friends_with_category:[{categoryId:1,categoryName:'work',buddyList:[{user_id:33}]}]})
  await bot.reloadFriendCategories()
  assert.equal(friend.class_name,'work')
  await friend.setClass(0)
  await friend.setRemark('test')
  assert.equal(friend.class_id,0)
  assert.equal(friend.remark,'test')
  assert.equal(setup().friend.remark,'Bob')
})
test('friend writes never assume successful deletion or silently omit a block',async()=>{
  const values={set_friend_remark:Error('failed')}
  const {friend,bot,calls}=setup(values)
  await assert.rejects(friend.setRemark('no'),/failed/)
  assert.equal(friend.remark,'Bob')
  await assert.rejects(bot.deleteFriend(33),{code:'UNSUPPORTED_ICQQ'})
  assert.equal(calls.length,1)
  assert.equal(await friend.delete(false),true)
  assert.equal(bot.fl.has(33),false)
})
test('membership lookup and mute list match icqq field names',async()=>{
  const {friend,group}=setup({get_group_member_list:[{user_id:33}],get_group_shut_list:[{uin:'33',shutUpTime:1750000000}]})
  assert.deepEqual(await friend.searchSameGroup(),[{groupName:'test',Group_Id:22}])
  await group.setRemark('group-note')
  assert.equal(group.info.group_remark,'group-note')
  const [row]=await group.getMuteMemberList()
  assert.equal(row.uin,33)
  assert.match(row.unMuteTime,/^\d{4}-\d{2}-\d{2} /)
})
test('user getFileInfo uses metadata, does not request server download or expose paths',async()=>{
  const {friend,member,calls}=setup({get_file:{file:'/not-public',file_name:'test.txt',file_size:'3'},get_private_file_url:{url:'https://mock.invalid/a'}})
  assert.deepEqual(await member.getFileInfo('001'),{fid:'001',name:'test.txt',size:3,url:'https://mock.invalid/a'})
  assert.deepEqual(calls[0][1],{file_id:'001',download:false})
  await assert.rejects(friend.getVideoUrl('missing'),{code:'INVALID_RESPONSE'})
})
test('roaming stamps use the account media cache and explicit refresh',async()=>{
  const {bot,calls}=setup({fetch_custom_face:['x','y']})
  await bot.getRoamingStamp()
  assert.deepEqual(await bot.getRoamingStamp(),['x','y'])
  bot.cleanCache()
  await bot.getRoamingStamp()
  await bot.getRoamingStamp(true)
  assert.equal(calls.length,3)
})
test('bot portrait aliases and online status stay on the selected account',async()=>{
  const {bot,calls}=setup()
  bot.setOnline(true)
  await bot.setPortrait(Buffer.from('abc'))
  await bot.setGroupPortrait(22,Buffer.from('abc'))
  assert.deepEqual(calls.map(c=>c[0]),['set_qq_avatar','set_group_portrait'])
  assert.equal(bot.status,11)
})
test('user approval matches full identity, type and sequence, shares single-use state',async()=>{
  const {receive,friend,bot,calls}=setup()
  const e=receive({post_type:'request',request_type:'group',sub_type:'invite',flag:'22|123|1|0'})
  assert.equal(e.seq,123)
  await assert.rejects(friend.setGroupReq(22,123),{code:'REQUEST_EXPIRED'})
  await assert.rejects(bot.pickUser(44).setGroupInvite(22,123),{code:'REQUEST_EXPIRED'})
  await assert.rejects(friend.setGroupInvite(23,123),{code:'REQUEST_EXPIRED'})
  await friend.setGroupInvite(22,123,false)
  await assert.rejects(e.approve(),{code:'REQUEST_HANDLED'})
  assert.equal(calls.length,1)
  assert.equal(calls[0][1].flag,e.flag)
})
test('friend approvals do not convert opaque flags to numeric IDs',async()=>{
  const {friend,receive,calls}=setup()
  receive({post_type:'request',request_type:'friend',sub_type:'single',flag:'00008'})
  await assert.rejects(friend.addFriendBack(8),{code:'REQUEST_EXPIRED'})
  await friend.addFriendBack('00008','ok')
  assert.equal(calls[0][1].remark,'ok')
})
test('card, title and dismissal notifications update the affected group only',()=>{
  const {receive,member,bot}=setup()
  receive({notice_type:'group_card',card_new:'Renamed'})
  receive({notice_type:'notify',sub_type:'title',title:'editor'})
  assert.equal(member.card,'Renamed')
  assert.equal(member.title,'editor')
  assert.equal(receive({notice_type:'group_dismiss'}).dismiss,true)
  assert.equal(bot.gl.has(22),false)
  assert.equal(bot.gml.has(22),false)
})
test('profile likes, poke recalls and flash-file events preserve their subtypes',()=>{
  const {receive}=setup()
  const like=receive({notice_type:'notify',sub_type:'profile_like',operator_id:55,times:3})
  assert.deepEqual([like.user_id,like.times],[55,3])
  assert.equal(receive({notice_type:'notify',sub_type:'poke_recall',target_id:111}).sub_type,'poke_recall')
  const progress=receive({notice_type:'flash_file',sub_type:'uploaded',file_set_id:'abc'})
  assert.equal(progress.user_id,undefined)
  assert.equal(progress.stage,'uploaded')
})
test('Miao file event and observed stranger cache reflect actual private packets',async()=>{
  const {bot,receive}=setup()
  const e=await normalizeMessage({post_type:'message',message_type:'private',user_id:55,self_id:111,message_id:34,
    sender:{nickname:'test'},message:[{type:'file',data:{file:'sample.zip',file_id:'001'}}]},bot)
  assert.equal(e.file.fid,'001')
  assert.equal(bot.getStrangerList().get(55).nickname,'test')
  receive({notice_type:'friend_add',user_id:55})
  assert.equal(bot.sl.has(55),false)
})
test('private history uses an icqq timestamp instead of treating it as a session sequence',async()=>{
  const {friend,calls}=setup({get_friend_msg_history:{messages:[2,3,5].map(time=>({time,user_id:33,message:'x'}))}})
  assert.deepEqual((await friend.getChatHistory(4,1)).map(row=>row.time),[3])
  assert.equal(calls[0][1].message_seq,0)
})
test('icqq segment conversions keep contact subtypes and protect flash images',async()=>{
  const parts=await encodeMessage([{type:'sface',id:1},{type:'dice',id:6},{type:'contact',data:{type:'qq',id:'3'}},{type:'share',title:'A',url:'B'}])
  assert.equal(parts[0].type,'face')
  assert.equal(parts[1].data.result,6)
  assert.equal(parts[2].data.type,'qq')
  assert.equal(parts[3].data.text,'A B')
  await assert.rejects(encodeMessage({type:'flash',file:Buffer.from('test')}),{code:'UNSUPPORTED_SEGMENT'})
})
test('icqq segment.fake nodes send through the group forward endpoint',async()=>{
  const {group,calls}=setup({send_group_forward_msg:{message_id:33}})
  await group.sendMsg([{type:'node',nickname:'demo',user_id:44,message:'forward'}])
  assert.equal(calls[0][0],'send_group_forward_msg')
  assert.equal(calls[0][1].messages[0].data.content[0].data.text,'forward')
})
