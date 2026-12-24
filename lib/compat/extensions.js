import { fault, qqId } from '../util.js'
import { decodeMessage, mediaFile } from '../message/index.js'
import { ocrResult, systemMessages } from './icqq.js'
import { clientContacts, groupContacts } from './contacts.js'

export function identifier(value) {
  if ((typeof value === 'string' && value.trim()) || Number.isSafeInteger(value)) return value
  throw fault('INVALID_ARGUMENT','缺少有效标识')
}
function count(value, max=100) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw fault('INVALID_ARGUMENT','数量超出允许范围')
  return value
}
function flag(value) {
  if (typeof value !== 'boolean') throw fault('INVALID_ARGUMENT','需要布尔值')
  return value
}
function required(value) {
  if (typeof value !== 'string' || !value.trim()) throw fault('INVALID_ARGUMENT','需要非空文本')
  return value
}
function decodeRows(result, bot, scope, depth = 0) {
  if (depth > 8 || !Array.isArray(result)) throw fault('INVALID_RESPONSE','消息列表无效或嵌套过深')
  return result.map(row => {
    const body = row?.message ?? row?.content
    if(scope?.user_id) {
      const peer=Number(row?.user_id)===bot.uin ? row?.target_id : row?.user_id
      if(row?.message_type==='group' || row?.group_id!=null || (peer!=null && Number(peer)!==scope.user_id))
        throw fault('INVALID_RESPONSE','私聊历史记录的会话不匹配')
    }
    if (body == null || (row.self_id != null && scope && Number(row.self_id) !== bot.uin)
      || (scope?.group_id && row.group_id != null && Number(row.group_id) !== scope.group_id))
      throw fault('INVALID_RESPONSE','消息记录无效或会话不匹配')
    const { replyId, ...decoded } = decodeMessage(body, bot.config.compatibility?.parseCQ)
    for (const item of decoded.message) {
      if (item.type === 'forward' && Array.isArray(item.content)) item.content = decodeRows(item.content,bot,null,depth+1)
    }
    return { ...row, ...decoded, ...(replyId != null ? { source:{message_id:replyId} } : {}) }
  })
}
async function history(bot, scope, message_seq=0, size=20, reverseOrder=false) {
  if (!Number.isSafeInteger(Number(message_seq)) || !/^-?\d+$/.test(String(message_seq))) throw fault('INVALID_ARGUMENT','历史消息起点无效')
  const result=await bot.api(scope.group_id?'get_group_msg_history':'get_friend_msg_history',
    { ...scope, message_seq, count:count(size), reverseOrder:flag(reverseOrder) })
  const rows=decodeRows(result?.messages,bot,scope)
  for (const row of rows) bot.rememberMessage({...scope,...row})
  return rows
}
export const botMethods = {
  getCookies(domain='') { return typeof domain==='string' ? this.cookies[domain]??'' : '' },
  getCsrfToken() { return this.bkn },
  ...clientContacts,
  getSystemMsg() { return systemMessages(this) },
  async reportReaded(message_id) {
    await this.api('mark_msg_as_read',{message_id:identifier(message_id)})
  },
  async imageOcr(input) {
    const session=this.client.session
    const image=await mediaFile(input,this.config.media||{})
    if(session!==this.client.session) throw fault('DISCONNECTED','连接已改变')
    return ocrResult(await this.api('ocr_image',{image}))
  },
  async setOnlineStatus(status=this.online_status || 11) {
    if(![11,31,41,50,60,70].includes(status)) throw fault('INVALID_ARGUMENT','不支持该在线状态')
    const session=this.client.session
    await this.api('set_online_status',{status,ext_status:0,battery_status:0})
    if(session!==this.client.session) throw fault('DISCONNECTED','连接已改变')
    this.online_status=status
    return true
  },
  async getChatHistory(messageId,size=20) {
    identifier(messageId)
    count(size)
    const session=this.client.session
    const cached=this.messages.get(String(messageId))
    const row=cached?.message_seq!=null ? cached : await this.getMsg(messageId)
    if(session!==this.client.session) throw fault('DISCONNECTED','连接已改变')
    if((row.self_id!=null && Number(row.self_id)!==this.uin) || String(row.message_id)!==String(messageId))
      throw fault('INVALID_RESPONSE','历史消息的账号或消息 ID 不匹配')
    // LLBot 的 message_id 是消息短 ID，历史 API 要求当前会话的 message_seq。
    const seq=Number(row.message_seq)
    if(!Number.isSafeInteger(seq)||seq<=0) throw fault('HISTORY_POSITION_UNKNOWN','协议端没有提供有效的消息序号')
    if(row.message_type==='group'||(row.group_id!=null&&row.message_type==null))
      return this.getGroupMsgHistory(qqId(row.group_id),seq,size)
    const peer=Number(row.user_id)===this.uin?row.target_id:row.user_id
    if(Number(peer)===this.uin || row.group_id!=null || (row.message_type && row.message_type!=='private'))
      throw fault('INVALID_RESPONSE','无法定位历史会话')
    return this.getFriendMsgHistory(qqId(peer),seq,size)
  },
  getGroupMsgHistory(id, ...args) { return history(this,{group_id:qqId(id)},...args) },
  getFriendMsgHistory(id, ...args) { return history(this,{user_id:qqId(id)},...args) },
  async getForwardMsg(id) {
    const result = await this.api('get_forward_msg',{message_id:String(identifier(id))})
    return decodeRows(result?.messages,this)
  },
  async setMsgEmojiLike(id, emoji, set=true) {
    await this.api('set_msg_emoji_like',{message_id:identifier(id), emoji_id:identifier(emoji), set:flag(set)})
    return true
  },
  fetchEmojiLike(id,emoji,size=20,cookie='') {
    return this.api('fetch_emoji_like',{message_id:identifier(id),emoji_id:identifier(emoji),count:count(size),cookie:String(cookie)})
  },
  async sendLike(id,times=1) {
    await this.api('send_like',{user_id:qqId(id),times:count(times,10)})
    return true
  },
  async getStrangerInfo(id,no_cache=false) {
    const user_id=qqId(id),session=this.client.session
    const info=await this.api('get_stranger_info',{user_id,no_cache:flag(no_cache)})
    if(session!==this.client.session) throw fault('DISCONNECTED','连接已改变')
    if(Number(info?.user_id)!==user_id) throw fault('INVALID_RESPONSE','查询用户不匹配')
    if(user_id===this.uin) {
      if(['male','female','unknown'].includes(info.sex)) this.sex=info.sex
      if(Number.isSafeInteger(info.age)&&info.age>=0) this.age=info.age
    }
    return {...info,user_id,area:info.area??[info.country,info.province,info.city].filter(Boolean).join(' ')}
  },
  getGroupInfo(id,noCache=false) { return this.pickGroup(id).getInfo(noCache) },
  getFriendList() { return this.fl },
  getGroupList(noCache = false) { return noCache ? this.reloadGroupList() : this.gl },
  recallMsg(id) { return this.deleteMsg(id) },
  sendGroupSign(id) { return this.pickGroup(id).sign() },
  sendGroupNotice(id,...args) { return this.pickGroup(id).announce(...args) },
  getGroupNotice(id) { return this.pickGroup(id).getNotices() },
  setEssenceMessage(id) { return this.api('set_essence_msg',{message_id:identifier(id)}).then(()=>true) },
  removeEssenceMessage(id) { return this.api('delete_essence_msg',{message_id:identifier(id)}).then(()=>true) },
  async setNickname(nickname) {
    await this.api('set_qq_profile',{nickname:required(nickname)})
    this.nickname=nickname
    return true
  },
  async getSignature() {
    const info=await this.getStrangerInfo(this.uin,true)
    if(Number(info?.user_id)!==this.uin || typeof info.long_nick!=='string')
      throw fault('INVALID_RESPONSE','当前账号签名不可用')
    return info.long_nick
  },
  async setSignature(personal_note='') {
    if (typeof personal_note !== 'string') throw fault('INVALID_ARGUMENT','签名需要文本')
    await this.api('set_qq_profile',{personal_note})
    return true
  },
  async setAvatar(input) {
    const session=this.client.session
    const file=await mediaFile(input,this.config.media||{})
    if(session!==this.client.session) throw fault('DISCONNECTED','连接已改变')
    await this.api('set_qq_avatar',{file})
  },
  sendTempMsg(groupId,userId,content,source) {
    return this.send('private',qqId(userId),content,source,qqId(groupId))
  }
}
export const groupMethods = {
  ...groupContacts,
  async getAtAllRemainder() {
    const data=await this.bot.api('get_group_at_all_remain',{group_id:this.group_id})
    const n=data?.remain_at_all_count_for_uin
    if(!Number.isSafeInteger(n)||n<0) throw fault('INVALID_RESPONSE','缺少当前账号有效的全体提醒剩余次数')
    return n
  },
  async setAvatar(input) {
    const session=this.bot.client.session
    const file=await mediaFile(input,this.bot.config.media||{})
    if(session!==this.bot.client.session) throw fault('DISCONNECTED','连接已改变')
    await this.bot.api('set_group_portrait',{group_id:this.group_id,file})
  },
  getChatHistory(...args) { return this.bot.getGroupMsgHistory(this.group_id,...args) },
  async sign() { await this.bot.api('send_group_sign',{group_id:this.group_id});return {result:0} },
  getSignedList() { return this.bot.api('get_group_signed_list',{group_id:this.group_id}) },
  getHonorInfo(type='all') {
    if (!['all','talkative','performer','legend','strong_newbie','emotion'].includes(type)) throw fault('INVALID_ARGUMENT','荣誉类型无效')
    return this.bot.api('get_group_honor_info',{group_id:this.group_id,type})
  },
  getEssence() { return this.bot.api('get_essence_msg_list',{group_id:this.group_id}) },
  addEssence(id) { return this.bot.setEssenceMessage(id) },
  removeEssence(id) { return this.bot.removeEssenceMessage(id) },
  setEssenceMessage(id) { return this.addEssence(id) },
  removeEssenceMessage(id) { return this.removeEssence(id) },
  async announce(content,image,options={}) {
    const session=this.bot.client.session
    const params={group_id:this.group_id,content:required(content)}
    for(const key of ['pinned','confirm_required','is_show_edit_card','tip_window','send_new_member'])
      params[key]=flag(options[key]??false)
    if(image!=null) params.image=await mediaFile(image,this.bot.config.media||{})
    if(session!==this.bot.client.session) throw fault('DISCONNECTED','连接已改变')
    await this.bot.api('_send_group_notice',params)
    return true
  },
  sendNotice(...args) { return this.announce(...args) },
  getNotices() { return this.bot.api('_get_group_notice',{group_id:this.group_id}) },
  async deleteNotice(id) {
    await this.bot.api('_delete_group_notice',{group_id:this.group_id,notice_id:String(identifier(id))})
    return true
  },
  renew() { return this.getInfo(true) }
}
export function installMethods(proto,methods) {
  for(const [key,value] of Object.entries(methods)) Object.defineProperty(proto,key,{value,writable:true,configurable:true})
}
