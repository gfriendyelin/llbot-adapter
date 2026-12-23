import { parseCQ } from './message/cq.js'
import { fault, qqId } from './util.js'

export const listFields=['bindGroups','allowGroups','blockGroups','blockUsers']
export function ids(value) {
  if(value==null || value==='') return []
  if(typeof value==='string') value=value.trim().split(/[\s,，]+/).filter(Boolean)
  if(!Array.isArray(value)) throw fault('INVALID_CONFIG','过滤规则需要号码列表')
  try { return [...new Set(value.map(qqId))] }
  catch { throw fault('INVALID_CONFIG','过滤规则只接受有效 QQ 或群号') }
}
export function filters(row) {
  return Object.fromEntries(listFields.map(k=>[k,ids(row[k])]))
}
export function validateRoutes(rows) {
  const bound=new Set()
  for(const row of rows) {
    if(!row.enabled) continue
    for(const id of row.bindGroups) {
      if(bound.has(id)) throw fault('INVALID_CONFIG','同一群只能绑定一个启用账号')
      if(!allowsGroup(row,id)) throw fault('INVALID_CONFIG','群绑定与账号过滤规则冲突')
      bound.add(id)
    }
  }
}
function allowsGroup(row,id) {
  return (!row.allowGroups.length || row.allowGroups.includes(id)) && !row.blockGroups.includes(id)
}
// 群消息由确定性的收件人选择器分配，不依赖跨账号不稳定的 message_id。
export function accepts(config,selfId,p) {
  const row=config.accounts.find(r=>r.selfId===selfId)
  if(!row?.enabled || row.blockUsers.includes(Number(p.user_id))) return false
  if(p.message_type!=='group') return true
  const gid=Number(p.group_id)
  if(!allowsGroup(row,gid)) return false
  const owner=config.accounts.find(r=>r.enabled && r.bindGroups.includes(gid))
  if(owner) return owner.selfId===selfId
  if(config.groupMode==='independent') return true
  const segments=typeof p.message==='string'&&config.compatibility?.parseCQ?parseCQ(p.message):p.message
  const mentions=Array.isArray(segments)?segments.filter(x=>x?.type==='at').map(x=>Number(x.data?.qq??x.qq)):[]
  const selected=mentions.find(id=>config.accounts.some(r=>r.selfId===id&&r.enabled))
  return (selected??config.defaultAccount)===selfId
}
