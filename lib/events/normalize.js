import { decodeMessage } from '../message/index.js'
import { qqId } from '../util.js'
import { rememberInbound, markRead } from '../compat/icqq.js'

export async function normalizeMessage(packet, bot, { allowSelfTrigger = false, parseCQ = false } = {}) {
  if (!['message', 'message_sent'].includes(packet.post_type) || !['group', 'private'].includes(packet.message_type)) return null
  if (packet.post_type === 'message_sent' && !allowSelfTrigger) return null
  const self_id = qqId(packet.self_id), user_id = qqId(packet.user_id)
  const session=bot.client?.session
  if (self_id !== bot.uin || (!allowSelfTrigger && user_id === self_id)) return null
  const { replyId, ...decoded } = decodeMessage(packet.message,parseCQ)
  // 保留原始包供扩展读取，但 isMaster、atBot 等宿主字段不得由上报包指定。
  const event = {
    ...decoded, raw_event: packet, post_type: 'message', self_id, user_id,
    message_type: packet.message_type, message_id: packet.message_id, time: packet.time,
    isGroup: packet.message_type === 'group', isPrivate: packet.message_type === 'private',
    sub_type: packet.sub_type || (packet.message_type === 'group' ? 'normal' : 'friend'),
    adapter: 'LLBot', bot, sender: { ...packet.sender, user_id },
    toString() { return this.raw_message }
  }
  const file=decoded.message.find(part=>part.type==='file')
  if(file?.fid!=null) event.file={...file}
  if (packet.message_type === 'group') {
    const seq=packet.message_seq??packet.real_seq??packet.seq
    if(Number.isSafeInteger(seq) && seq>0) event.seq=seq
    event.group_id = qqId(packet.group_id)
    event.group = bot.pickGroup(event.group_id)
    event.group_name = packet.group_name || event.group.name
    if (packet.group_name) bot.gl.set(event.group_id, { ...event.group.info, group_name: packet.group_name })
    bot.rememberMember(event.group_id, { ...event.sender, role: event.sender.role })
    // sender.role 通常由 OneBot 提供；缺失时按需查询，不默认授予权限。
    if (!['owner', 'admin', 'member'].includes(event.sender.role)) {
      try { await bot.getGroupMemberInfo(event.group_id, user_id, true) } catch { /* 保持角色未知 */ }
    }
    event.member = bot.pickMember(event.group_id, user_id)
    event.sender.getAvatarUrl = size => event.member.getAvatarUrl(size)
    event.getAvatarUrl = size => event.member.getAvatarUrl(size)
  } else {
    event.friend = bot.pickUser(user_id)
    if(!bot.fl.has(user_id) && bot.sl && user_id!==bot.uin) {
      bot.sl.delete(user_id)
      bot.sl.set(user_id,{user_id,nickname:event.sender.nickname||String(user_id)})
      while(bot.sl.size>(bot.config.cache?.messageLimit??2000)) bot.sl.delete(bot.sl.keys().next().value)
    }
    const tempGroup = packet.sub_type==='group' ? packet.group_id ?? packet.sender?.group_id : undefined
    if (tempGroup != null) {
      event.temp_group_id=qqId(tempGroup)
      const contact=Object.create(event.friend)
      contact.temp_group_id=event.temp_group_id
      contact.markRead=time=>markRead(bot,'private',user_id,time,event.temp_group_id)
      contact.sendMsg=(content,source)=>bot.sendTempMsg(event.temp_group_id,user_id,content,source)
      event.friend=contact
    }
    event.getAvatarUrl = size => event.friend.getAvatarUrl(size)
  }
  if (replyId != null) {
    // 引用 ID 与 icqq seq/rand 无关，保留真实 OneBot 标识。
    const cached = bot.messages.get(String(replyId))
    const sameChat = event.isGroup
      ? cached?.group_id === event.group_id
      : cached?.user_id === user_id && (cached?.temp_group_id ?? null) === (event.temp_group_id ?? null)
    event.source = { message_id: replyId, ...(sameChat ? { user_id: cached.user_id, time: cached.time, message: cached.message } : {}) }
  }
  event.reply = (content, quote = false) => packet.message_type === 'group'
    ? event.group.sendMsg(content, quote ? { message_id: packet.message_id } : undefined)
    : event.friend.sendMsg(content, quote ? { message_id: packet.message_id } : undefined)
  event.recall = () => bot.deleteMsg(packet.message_id)
  if(session!==bot.client?.session) return null
  rememberInbound(bot,event,packet)
  bot.rememberMessage({ message_id:event.message_id, message_seq:packet.message_seq, message_type:event.message_type,
    user_id, group_id:event.group_id, temp_group_id:event.temp_group_id, time:event.time, message:event.message })
  bot.stat.recv_msg_cnt++
  return event
}
