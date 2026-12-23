import { fault, qqId } from '../util.js'

function label(value) {
  if(typeof value!=='string') throw fault('INVALID_ARGUMENT','备注需要文本')
  return value
}
function current(bot,session) {
  if(bot.client.session!==session) throw fault('DISCONNECTED','原连接已经关闭')
}
const invalid=message=>fault('INVALID_RESPONSE',message)
const unsupported=message=>fault('UNSUPPORTED_ICQQ',message)

export const clientContacts={
  async getVideoUrl(fid) {
    if(typeof fid!=='string'||!fid.trim()) throw fault('INVALID_ARGUMENT','需要 LLBot 文件 ID')
    const file=await this.api('get_file',{file_id:fid,download:false})
    if(typeof file?.url!=='string'||!/^https?:\/\//i.test(file.url)) throw invalid('协议端没有返回可用的视频链接')
    return file.url
  },
  setPortrait(file) { return this.setAvatar(file) },
  setGroupPortrait(gid,file) { return this.pickGroup(gid).setAvatar(file) },
  deleteFriend(uid,block=true) { return this.pickFriend(uid).delete(block) },
  getStrangerList() { return this.sl },
  async getRoamingStamp(noCache=false) {
    if(!noCache && this.stampReady) return [...this.stamp]
    const session=this.client.session
    const urls=await this.api('fetch_custom_face')
    current(this,session)
    if(!Array.isArray(urls)||urls.some(url=>typeof url!=='string')) throw invalid('无效收藏表情列表')
    this.stamp=new Set(urls)
    this.stampReady=true
    return [...this.stamp]
  },
  cleanCache() {
    // 仅清理适配器自己的媒体缓存。清除消息、联系人或待处理申请会破坏会话语义。
    this.stamp.clear()
    this.stampReady=false
  },
  async reloadFriendCategories() {
    const session=this.client.session
    const rows=await this.api('get_friends_with_category')
    current(this,session)
    if(!Array.isArray(rows)) throw invalid('无效好友分组列表')
    const classes=new Map(), updates=new Map()
    for(const row of rows) {
      const id=row?.categoryId
      if(!Number.isSafeInteger(id)||id<0||typeof row.categoryName!=='string'||!Array.isArray(row.buddyList))
        throw invalid('好友分组信息不完整')
      classes.set(id,row.categoryName)
      for(const friend of row.buddyList) updates.set(qqId(friend.user_id),{class_id:id,class_name:row.categoryName})
    }
    this.classes.clear()
    for(const [id,name] of classes) this.classes.set(id,name)
    for(const [uid,entry] of this.fl) this.fl.set(uid,{...entry,class_id:undefined,class_name:undefined,...updates.get(uid)})
    return this.classes
  }
}

export const userMethods={
  getVideoUrl(fid,md5) { return this.bot.getVideoUrl(fid,md5) },
  async getFileInfo(fid) {
    if(typeof fid!=='string'||!fid.trim()) throw fault('INVALID_ARGUMENT','需要私聊文件 ID')
    const session=this.bot.client.session
    const file=await this.bot.api('get_file',{file_id:fid,download:false})
    current(this.bot,session)
    if(!file || typeof file!=='object'||(file.file_id!=null && String(file.file_id)!==fid))
      throw invalid('私聊文件信息无效')
    const url=file.url||await this.asFriend().getFileUrl(fid)
    if(typeof url!=='string'||!/^https?:\/\//i.test(url)) throw invalid('没有可用的私聊文件链接')
    const size=Number(file.file_size??file.size)
    return {fid,url,name:file.file_name??file.name,...(Number.isSafeInteger(size)&&size>=0?{size}:{}),
      ...(file.md5?{md5:file.md5}:{}),...(file.duration!=null?{duration:file.duration}:{})}
  },
  setFriendReq(seq,yes=true,remark='',block=false) {
    return this.bot.requests.byUser('friend',undefined,this.user_id,undefined,seq,yes,remark,block)
  },
  addFriendBack(seq,remark='') {
    return this.bot.requests.byUser('friend','single',this.user_id,undefined,seq,true,remark,false)
  },
  setGroupReq(gid,seq,yes=true,reason='',block=false) {
    return this.bot.requests.byUser('group','add',this.user_id,qqId(gid),seq,yes,reason,block)
  },
  setGroupInvite(gid,seq,yes=true,block=false) {
    return this.bot.requests.byUser('group','invite',this.user_id,qqId(gid),seq,yes,'',block)
  }
}

export const friendMethods={
  async setRemark(remark) {
    const session=this.bot.client.session
    await this.bot.api('set_friend_remark',{user_id:this.user_id,remark:label(remark)})
    current(this.bot,session)
    if(this.bot.fl.has(this.user_id)) this.bot.fl.set(this.user_id,{...this.info,remark})
  },
  async setClass(id) {
    if(!Number.isSafeInteger(id)||id<0) throw fault('INVALID_ARGUMENT','分组 ID 必须为非负整数')
    const session=this.bot.client.session
    await this.bot.api('set_friend_category',{user_id:this.user_id,category_id:id})
    current(this.bot,session)
    if(this.bot.fl.has(this.user_id)) this.bot.fl.set(this.user_id,{...this.info,class_id:id,class_name:this.bot.classes.get(id)})
  },
  async delete(block=true) {
    if(block!==false) throw unsupported('协议端不能同时拉黑，未删除好友。仅删除请明确传 false')
    const session=this.bot.client.session
    await this.bot.api('delete_friend',{user_id:this.user_id})
    current(this.bot,session)
    this.bot.fl.delete(this.user_id)
    return true
  },
  async searchSameGroup() {
    const session=this.bot.client.session, matches=[]
    for(const [gid,group] of [...this.bot.gl]) {
      current(this.bot,session)
      const members=await this.bot.getGroupMemberList(gid)
      current(this.bot,session)
      if(members.has(this.user_id)) matches.push({groupName:group.group_name,Group_Id:gid})
    }
    return matches
  }
}

function formatTime(value) {
  const d=new Date(Number(value)*1000)
  if(!Number.isFinite(d.getTime())) throw invalid('禁言截止时间无效')
  const two=n=>String(n).padStart(2,'0')
  return d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())+' '+d.getHours()+':'+d.getMinutes()
}
export const groupContacts={
  async setRemark(remark='') {
    const session=this.bot.client.session
    await this.bot.api('set_group_remark',{group_id:this.group_id,remark:label(remark)})
    current(this.bot,session)
    this.bot.gl.set(this.group_id,{...this.info,group_remark:remark,remark})
  },
  async getMuteMemberList() {
    const rows=await this.bot.api('get_group_shut_list',{group_id:this.group_id})
    if(!Array.isArray(rows)) throw invalid('禁言列表无效')
    return rows.map(row=>({uin:qqId(row?.uin),unMuteTime:formatTime(row.shutUpTime)}))
  }
}
