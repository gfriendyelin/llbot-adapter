import { qqId, fault } from '../util.js'

export async function simpleInfo(bot, uid) {
  const data=await bot.getStrangerInfo(uid)
  if(!data || Number(data.user_id)!==uid || typeof data.nickname!=='string')
    throw fault('INVALID_RESPONSE','用户资料不完整或账号不匹配')
  const area=data.area ?? [data.country,data.province,data.city].filter(Boolean).join(' ')
  return {user_id:uid,nickname:data.nickname,sex:['male','female'].includes(data.sex)?data.sex:'unknown',
    age:Number.isInteger(data.age)?data.age:0,area:String(area)}
}

// mark_msg_as_read 只接受真实消息 ID。单独保留入站索引，历史查询和转发节点不能改变已读位置。
export function rememberInbound(bot,e,p) {
  if(!bot.readMarkers || e.message_id==null || e.user_id===bot.uin || p.post_type!=='message') return
  const id=String(e.message_id)
  const chat=e.isGroup?'g:'+e.group_id:e.temp_group_id?'t:'+e.temp_group_id+':'+e.user_id:'p:'+e.user_id
  const marker={chat,id:e.message_id,seq:p.message_seq??p.real_seq??p.seq,time:e.time,session:bot.client.session}
  bot.readMarkers.delete(id)
  bot.readMarkers.set(id,marker)
  while(bot.readMarkers.size>(bot.config.cache?.messageLimit??2000)) bot.readMarkers.delete(bot.readMarkers.keys().next().value)
}
export async function markRead(bot,kind,peer,position,tempGroup) {
  const group=kind==='group'
  const chat=group?'g:'+peer:tempGroup?'t:'+tempGroup+':'+peer:'p:'+peer
  if(position!==undefined && (!Number.isSafeInteger(position)||position<0))
    throw fault('INVALID_ARGUMENT','已读位置必须为非负整数')
  let target
  for(const row of bot.readMarkers.values()) {
    if(row.chat!==chat || row.session!==bot.client.session) continue
    if(group && position && Number(row.seq)!==position) continue
    if(!group && position!==undefined && !(Number(row.time)<=position)) continue
    if(!target || !(Number(row.time)<Number(target.time))) target=row
  }
  if(!target) throw fault('READ_TARGET_UNKNOWN','当前连接中没有可定位的入站消息')
  await bot.reportReaded(target.id)
}

export function ocrResult(data) {
  if(!Array.isArray(data?.texts)) throw fault('INVALID_RESPONSE','OCR 结果缺少文本列表')
  const wordslist=data.texts.map(item=>{
    if(typeof item?.text!=='string'||!Number.isFinite(item.confidence)||!Array.isArray(item.coordinates))
      throw fault('INVALID_RESPONSE','OCR 文本格式错误')
    const polygon=item.coordinates.map(point=>{
      if(!Number.isFinite(point?.x)||!Number.isFinite(point.y)) throw fault('INVALID_RESPONSE','OCR 坐标格式错误')
      return {x:point.x,y:point.y}
    })
    return {words:item.text,confidence:item.confidence,polygon}
  })
  return {language:data.language||'unknown',wordslist,toString(){return this.wordslist.map(item=>item.words).join('')}}
}

// 列表里的 request_id 可能与事件 flag 表达不同。只复用当前会话的真实申请，不凭查询结果创建审批权限。
export async function systemMessages(bot) {
  const session=bot.client.session
  const data=await bot.api('get_group_system_msg',{})
  if(session!==bot.client.session) throw fault('DISCONNECTED','申请查询期间连接已改变')
  const out=[]
  for(const [field,type,prefix] of [['invited_requests','invite','invitor'],['join_requests','add','requester']]) {
    if(!Array.isArray(data?.[field])) throw fault('INVALID_RESPONSE','群申请列表无效')
    for(const row of data[field]) {
      if(row?.checked!==false) continue
      const seq=String(row.request_id)
      if(!/^\d+$/.test(seq) || (typeof row.request_id==='number'&&!Number.isSafeInteger(row.request_id)))
        throw fault('INVALID_RESPONSE','申请编号无效')
      const gid=qqId(row.group_id), uid=qqId(row[prefix+'_uin'])
      const matched=[...bot.requests.pending.values()].filter(entry=>{
        if(entry.type!=='group'||entry.session!==session||entry.sub!==type||entry.gid!==gid||entry.uid!==uid) return false
        const fields=entry.flag.split('|')
        return entry.flag===seq || (fields.length===4 && fields[0]===String(gid) && fields[1]===seq)
      })
      const entry=matched.length===1?matched[0]:undefined
      if(entry?.used) continue
      out.push({post_type:'request',request_type:'group',sub_type:type,self_id:bot.uin,
        group_id:gid,group_name:row.group_name||'',user_id:uid,nickname:row[prefix+'_nick']||'',
        comment:String(row.message??''),flag:entry?.flag??seq,seq:row.request_id,time:0,
        approve(yes=true,reason='',block=false) {
          if(!entry) return Promise.reject(fault('REQUEST_EXPIRED','没有与该申请匹配的本次连接事件'))
          return bot.requests.decide('group',entry.flag,yes,reason,block,entry)
        }})
    }
  }
  for(const entry of bot.requests.pending.values()) {
    if(entry.type!=='friend'||entry.session!==session||entry.used) continue
    out.push({post_type:'request',request_type:'friend',sub_type:entry.sub,self_id:bot.uin,
      user_id:entry.uid,nickname:entry.nickname,comment:entry.comment,time:entry.time,flag:entry.flag,seq:entry.seq,
      approve(yes=true,remark='',block=false) {
        return bot.requests.decide('friend',entry.flag,yes,remark,block,entry)
      }})
  }
  return out
}
