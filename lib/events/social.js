import { qqId, fault } from '../util.js'

const types = new Map([
  ['group_card','card'], ['group_dismiss','dismiss'], ['flash_file','flash_file'],
  ['group_increase', 'increase'], ['group_decrease', 'decrease'], ['group_admin', 'admin'],
  ['group_msg_emoji_like','emoji_like'], ['essence','essence'], ['group_essence','essence'],
  ['group_ban', 'ban'], ['group_recall', 'recall'], ['group_upload', 'upload'],
  ['friend_recall', 'recall'], ['friend_add', 'increase']
])
const validFlag = value => typeof value === 'string' && value.trim() && value.length <= 4096
const requestTtlMs = 10 * 60 * 1000

// 仅对有可靠标识的通知去重。同一人连续戳两次不能因为秒级时间戳相同而合并。
export function socialKey(p, config) {
  if (p.post_type === 'request' && config.requests && validFlag(p.flag)) {
    const friend = p.request_type === 'friend' && ['', 'add', 'single'].includes(p.sub_type ?? '')
    if (friend || (p.request_type === 'group' && ['add','invite'].includes(p.sub_type))) {
      return JSON.stringify([p.self_id, 'request', p.request_type, p.flag])
    }
  }
  if (p.post_type !== 'notice' || !config.notices) return
  if (!types.has(p.notice_type) && !(p.notice_type === 'notify' && ['poke','poke_recall','title','profile_like'].includes(p.sub_type))) return
  const identity = p.notice_type.endsWith('_recall') ? p.message_id : p.notice_id
  return identity == null ? null : JSON.stringify([p.self_id, 'notice', p.notice_type, p.group_id || p.user_id, identity])
}

function baseEvent(p, bot, group, user_id) {
  const e = {
    post_type:p.post_type, self_id:bot.uin, bot, user_id, time:p.time, raw_event:p,
    adapter:'LLBot', isGroup:group, isPrivate:!group,
    nickname:p.nickname || p.sender?.nickname || String(user_id)
  }
  if (group) {
    e.group_id = qqId(p.group_id)
    e.group = bot.pickGroup(e.group_id)
    e.group_name = p.group_name || e.group.name
    if (user_id !== 0) e.member = e.group.pickMember(user_id)
    e.reply = content => e.group.sendMsg(content)
  } else {
    e.friend = bot.pickFriend(user_id)
    e.reply = content => e.friend.sendMsg(content)
  }
  return e
}

export function normalizeSocial(p, bot, config) {
  if (Number(p.self_id) !== bot.uin || socialKey(p, config) === undefined) return null
  if (p.post_type === 'request') {
    const group = p.request_type === 'group'
    const e = baseEvent(p, bot, group, qqId(p.user_id))
    e.request_type = p.request_type
    e.sub_type = group ? p.sub_type : p.sub_type === 'single' ? 'single' : 'add'
    e.flag = p.flag
    const parts=group?p.flag.split('|'):[]
    const seq=p.seq??(parts.length===4&&parts[0]===String(e.group_id)?parts[1]:p.flag)
    e.seq=typeof seq==='string'&&/^[1-9]\d*$/.test(seq)&&Number.isSafeInteger(Number(seq))?Number(seq):seq
    e.comment = String(p.comment ?? '')
    if (p.inviter_id) e.inviter_id = qqId(p.inviter_id)
    if (p.role) e.role = p.role
    e.approve = bot.requests.register(e)
    return e.approve ? e : null
  }
  if(p.notice_type==='flash_file') return {post_type:'notice',notice_type:'llbot',sub_type:'flash_file',self_id:bot.uin,bot,
    raw_event:p,stage:p.sub_type,file_set_id:p.file_set_id,title:p.title,files:p.files}
  if(p.notice_type==='notify' && p.sub_type==='profile_like') {
    const uid=qqId(p.operator_id), times=Number(p.times)
    if(!Number.isSafeInteger(times)||times<1) return null
    return {...baseEvent(p,bot,false,uid),notice_type:'friend',sub_type:'profile_like',
      operator_id:uid,nickname:p.operator_nick||String(uid),times}
  }
  if(p.notice_type==='notify' && p.sub_type==='title') {
    if(typeof p.title!=='string') return null
    const e=baseEvent(p,bot,true,qqId(p.user_id))
    bot.rememberMember(e.group_id,{user_id:e.user_id,title:p.title})
    return {...e,notice_type:'group',sub_type:'title',title:p.title}
  }
  const poke = p.notice_type === 'notify'
  const group = poke ? Number(p.group_id || 0) !== 0 : p.notice_type==='essence' || p.notice_type.startsWith('group_')
  const target = poke ? p.user_id ?? p.operator_id : p.user_id ?? p.sender_id
  const uid = ['group_ban','group_msg_emoji_like'].includes(p.notice_type) && [undefined,0,'0'].includes(target) ? 0 : qqId(target)
  const actor = poke ? qqId(p.operator_id || uid) : uid
  if (poke && actor === bot.uin && !bot.config.compatibility?.allowSelfTrigger) return null
  const e = baseEvent(p, bot, group, actor)
  e.notice_type = group ? 'group' : 'friend'
  e.sub_type = poke ? p.sub_type : types.get(p.notice_type)
  if (p.operator_id) e.operator_id = qqId(p.operator_id)
  if (poke) {
    e.operator_id = actor
    e.target_id = qqId(p.target_id)
    e.action = p.action || p.raw_info?.find?.(x => x.type === 'nor')?.txt || '戳了戳'
    e.suffix = p.suffix || ''
  } else if(e.sub_type==='card') {
    if(typeof p.card_new!=='string') return null
    e.card_new=p.card_new
    e.card_old=p.card_old??e.member.info.card??''
    bot.rememberMember(e.group_id,{user_id:uid,card:e.card_new})
  } else if(e.sub_type==='dismiss') {
    e.dismiss=true
    e.operator_id=uid
    bot.forgetMember(e.group_id,bot.uin)
  } else if (['emoji_like','essence'].includes(e.sub_type)) {
    if(p.message_id==null) return null
    e.message_id=p.message_id
    e.set=e.sub_type==='essence'?p.sub_type==='add':p.is_add===true
    if(e.sub_type==='emoji_like') e.likes=Array.isArray(p.likes)?p.likes:[]
  } else if (e.sub_type === 'recall') {
    if (p.message_id == null) return null
    e.operator_id ??= uid
    e.message_id = p.message_id
    const cached = bot.messages.get(String(e.message_id))
    const marker = bot.readMarkers?.get(String(e.message_id))
    if(marker?.chat===(group?'g:'+e.group_id:'p:'+uid)) bot.readMarkers.delete(String(e.message_id))
    if (group ? cached?.group_id === e.group_id : !cached?.group_id && cached?.user_id === uid) bot.messages.delete(String(e.message_id))
  } else if (e.sub_type === 'upload') {
    if (!p.file?.id && !p.file?.file_id) return null
    e.file = { ...p.file, fid: p.file.id ?? p.file.file_id }
  } else if (!group) {
    bot.sl.delete(uid)
    bot.fl.set(uid, { ...bot.fl.get(uid), user_id:uid, nickname:p.nickname || e.friend.nickname })
  } else if (e.sub_type === 'increase') {
    bot.memberUpdated.delete('list:' + e.group_id)
    if (uid === bot.uin && !bot.gl.has(e.group_id)) bot.gl.set(e.group_id, { group_id:e.group_id, group_name:e.group_name })
    bot.rememberMember(e.group_id, { user_id:uid, nickname:e.nickname, role:undefined })
  } else if (e.sub_type === 'decrease') {
    e.operator_id ??= uid
    e.dismiss = p.dismiss === true
    e.member = { ...e.member.info }
    e.kicked = ['kick','kick_me'].includes(p.sub_type)
    bot.forgetMember(e.group_id, uid)
  } else if (e.sub_type === 'admin') {
    if (!['set','unset'].includes(p.sub_type)) return null
    e.set = p.sub_type === 'set'
    // 角色变更后下一次权限查询由最新事件或接口决定。
    bot.rememberMember(e.group_id, {user_id:uid, role:e.set?'admin':'member'})
  } else if (e.sub_type === 'ban') {
    e.duration = p.sub_type === 'lift_ban' ? 0 : Number(p.duration)
    const whole = uid === 0 && e.duration === -1
    if (!Number.isSafeInteger(e.duration) || (e.duration < 0 && !whole)) return null
    if (uid) bot.rememberMember(e.group_id, { user_id:uid, shut_up_timestamp:e.duration ? (Number(p.time) || Math.floor(Date.now()/1000)) + e.duration : 0 })
    else bot.gl.set(e.group_id, {...e.group.info, all_muted:e.duration !== 0})
  }
  return e
}

export class Requests {
  constructor(bot) { this.bot = bot; this.pending = new Map() }
  register(e) {
    const key = e.request_type + ':' + e.flag
    const now=Date.now()
    for (const [oldKey,old] of this.pending) if (now-old.createdAt>requestTtlMs) this.pending.delete(oldKey)
    const old=this.pending.get(key)
    const changedSequence=old && old.seq!=null && e.seq!=null && String(old.seq)!==String(e.seq)
    const changedTime=old && old.time!=null && e.time!=null && Number(old.time)!==Number(e.time)
    if (old && !changedSequence && !changedTime) return null
    if (old) this.pending.delete(key)
    const entry = { type:e.request_type, sub:e.sub_type, flag:e.flag, gid:e.group_id, uid:e.user_id, seq:e.seq, nickname:e.nickname, comment:e.comment, time:e.time, createdAt:now, session:this.bot.client.session }
    this.pending.set(key, entry)
    while (this.pending.size > (this.bot.config.cache?.messageLimit ?? 2000)) this.pending.delete(this.pending.keys().next().value)
    return (approve, text, block) => this.decide(e.request_type, e.flag, approve, text, block, entry)
  }
  async byUser(type,sub,uid,gid,seq,yes,text,block) {
    if(typeof seq!=='string'&&!Number.isSafeInteger(seq)) throw fault('INVALID_REQUEST','缺少申请编号')
    const matches=[...this.pending.values()].filter(e=>e.type===type && e.uid===uid && e.gid===gid &&
      (!sub||e.sub===sub) && e.session===this.bot.client.session &&
      (e.flag===String(seq)||(e.seq!=null && String(e.seq)===String(seq))))
    if(matches.length!==1) throw fault('REQUEST_EXPIRED','无法唯一确定当前会话中的申请')
    const entry=matches[0]
    return this.decide(type,entry.flag,yes,text,block,entry)
  }
  decide(type, flag, approve=true, text='', block=false, expected) {
    const run = async () => {
      const entry = this.pending.get(type + ':' + flag)
      if (!entry || (expected && entry !== expected) || entry.session !== this.bot.client.session) throw fault('REQUEST_EXPIRED','申请已过期或来自旧连接')
      if (typeof approve !== 'boolean' || typeof text !== 'string' || block !== false) throw fault('INVALID_REQUEST','仅支持布尔决定和备注或理由，不支持拉黑')
      if (entry.used) throw fault('REQUEST_HANDLED','此申请已提交，未重复执行')
      entry.used = true
      const params = type === 'group' ? {flag, sub_type:entry.sub, approve, reason:text} : {flag, approve, remark:text}
      await this.bot.api('set_' + type + '_add_request', params)
      return true
    }
    // Miao 内置 friend/invite 有不 await 的调用点，同时给主动 await 的插件保留失败原因。
    const task = run()
    task.catch(err => this.bot.logger.warn?.('申请处理失败：' + (err.code || 'API_ERROR')))
    return task
  }
}
