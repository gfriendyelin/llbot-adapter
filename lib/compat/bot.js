import { botMethods, groupMethods, installMethods, identifier } from './extensions.js'
import { parseCQ } from '../message/cq.js'
import { EventEmitter } from 'node:events'
import { decodeMessage, encodeMessage, makeForward, isForward, encodeForward } from '../message/index.js'
import { qqId, fault } from '../util.js'
import { Requests } from '../events/social.js'
import { GroupFiles, upload, transfer } from './files.js'
import { markRead, simpleInfo } from './icqq.js'
import { actionInterface, contactInterface } from '../onebot/actions.js'
import { userMethods, friendMethods } from './contacts.js'
import { clearSession, sessionView, csrfValue } from './web-session.js'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

function boolean(value) {
  if (typeof value !== 'boolean') throw fault('INVALID_ARGUMENT','开关必须为布尔值')
  return value
}
function text(value) {
  if (typeof value !== 'string') throw fault('INVALID_ARGUMENT','需要字符串')
  return value
}

const avatar = (uin, size = 640) => `https://q1.qlogo.cn/g?b=qq&s=${size}&nk=${uin}`
const sourceId = source => source && typeof source === 'object' ? source.message_id ?? source.id : source

export class LLBot extends EventEmitter {
  constructor(client, { config = {}, logger = console } = {}) {
    super()
    this.client = client
    this.config = config
    this.logger = logger
    this.adapter = 'LLBot'
    this.fl = new Map()
    this.sl = new Map()
    this.classes = new Map()
    this.stamp = new Set()
    this.tiny_id = ''
    this.bid = ''
    this.nickname = ''
    this.sex = 'unknown'
    this.age = 0
    this.online_status = 0
    this.gl = new Map()
    // gml 只保存从协议端拉取过的完整群成员表；零散成员信息放 memberCache，
    // 避免宿主把“部分成员”当成完整成员表（如白名单类插件）。
    this.gml = new Map()
    this.memberCache = new Map()
    this.contacts = new Map()
    this.inflight = new Map()
    this.memberUpdated = new Map()
    this.messages = new Map()
    this.readMarkers = new Map()
    this.stat = { start_time: Math.floor(Date.now() / 1000), recv_msg_cnt: 0, sent_msg_cnt: 0 }
    this.online = false
    this.requests = new Requests(this)
    this.llbot = { ...actionInterface(this), parseCQ, call: (action, params) => client.call(action, params), capabilities: {
      nestedForward: config.compatibility?.nestedForward === 'nodes', fileUpload: true, groupManagement: true,
      notices: !!config.events?.notices, requests: !!config.events?.requests
    } }
  }

  async initialize(login, version = {}) {
    const uin = qqId(login.user_id)
    if (this.uin && this.uin !== uin) throw fault('ACCOUNT_CHANGED', '连接账号发生变化，拒绝复用现有联系人对象')
    this.uin = uin
    this.nickname = login.nickname || String(uin)
    this.version = { ...version, id: 'QQ', name: 'LLBot.Adapter', version: version.app_version || 'unknown' }
    const results = await Promise.allSettled([this.reloadFriendList(), this.reloadGroupList()])
    results.forEach((result, index) => { if (result.status === 'rejected') this.logger.warn?.(`${index ? '群' : '好友'}列表加载失败：${result.reason.code || 'API_ERROR'}`) })
  }

  async api(action, params = {}) { return (await this.client.call(action, params)).data }
  setOnline(online) {
    this.online = online === true
    if(!this.online) clearSession(this)
    this.online_status = this.online ? this.online_status || 11 : 0
  }
  group(...ids) { return this.listenFor('group_id',ids) }
  user(...ids) { return this.listenFor('user_id',ids) }
  listenFor(key,ids) {
    const match=new Set(ids.map(qqId))
    return listener=>{
      if(typeof listener!=='function') throw fault('INVALID_ARGUMENT','需要事件监听函数')
      const handler=e=>{
        if(!match.has(e[key])) return
        try { Promise.resolve(listener.call(this,e)).catch(()=>this.logger.warn?.('账号事件订阅处理失败')) }
        catch { this.logger.warn?.('账号事件订阅处理失败') }
      }
      this.on('llbot:dispatch',handler)
      return ()=>{this.off('llbot:dispatch',handler)}
    }
  }
  em(name,event={}) {
    if(typeof name!=='string'||!name||name==='error'||name.startsWith('error.')) throw fault('INVALID_ARGUMENT','无效事件名称')
    const data=event.self_id===this.uin ? event : {...event,self_id:this.uin}
    this.emit('llbot:dispatch',data)
    const parts=name.split('.')
    while(parts.length) { this.emit(parts.join('.'),data);parts.pop() }
  }
  get dir() {
    if(!this.uin) throw fault('ACCOUNT_NOT_READY','账号尚未确定')
    const directory=path.resolve('data','llbot-adapter',String(qqId(this.uin)))
    mkdirSync(directory,{recursive:true})
    return directory
  }
  get cookies() { return sessionView(this) }
  get bkn() { return csrfValue(this) }
  get status() { return this.online_status??0 }
  isOnline() { return this.online && this.client.connected }
  getAvatarUrl(size) { return avatar(this.uin, size) }

  async reloadFriendList() {
    const list = await this.api('get_friend_list')
    if (!Array.isArray(list)) throw fault('INVALID_RESPONSE', '好友列表响应不是数组')
    const next = list.map(item => [qqId(item.user_id), { ...item, user_id: qqId(item.user_id) }])
    const previous=new Map(this.fl)
    this.fl.clear()
    for (const [key, value] of next) {
      const prior=previous.get(key)
      this.sl.delete(key)
      this.fl.set(key,{class_id:prior?.class_id,class_name:prior?.class_name,...value})
    }
    return this.fl
  }
  async reloadGroupList() {
    const list = await this.api('get_group_list', { no_cache: true })
    if (!Array.isArray(list)) throw fault('INVALID_RESPONSE', '群列表响应不是数组')
    const next = list.map(item => [qqId(item.group_id), { ...item, group_id: qqId(item.group_id) }])
    this.gl.clear()
    for (const [key, value] of next) this.gl.set(key, value)
    for (const key of this.gml.keys()) if (!this.gl.has(key)) this.gml.delete(key)
    for (const key of this.memberCache.keys()) if (!this.gl.has(key)) this.memberCache.delete(key)
    return this.gl
  }

  getMemberInfo(groupId, userId) {
    const gid = qqId(groupId), uid = qqId(userId)
    return this.gml.get(gid)?.get(uid) || this.memberCache.get(gid)?.get(uid)
  }

  rememberMember(groupId, data) {
    const gid = qqId(groupId), uid = qqId(data.user_id)
    this.memberUpdated.set(`${gid}:${uid}`, Date.now())
    // 已加载过完整成员表时直接补进 gml，否则只记到零散缓存。
    const full = this.gml.get(gid)
    if (full) {
      const info = { ...full.get(uid), ...data, group_id: gid, user_id: uid }
      full.set(uid, info)
      return info
    }
    if (!this.memberCache.has(gid)) this.memberCache.set(gid, new Map())
    const map = this.memberCache.get(gid)
    const info = { ...map.get(uid), ...data, group_id: gid, user_id: uid }
    map.set(uid, info)
    return info
  }

  forgetMember(gid, uid) {
    this.memberUpdated.delete('list:' + gid)
    this.memberUpdated.delete(gid + ':' + uid)
    this.gml.get(gid)?.delete(uid)
    this.memberCache.get(gid)?.delete(uid)
    if (uid === this.uin) {
      this.gl.delete(gid)
      this.gml.delete(gid)
      this.memberCache.delete(gid)
      for (const key of this.memberUpdated.keys()) if (key.startsWith(gid + ':')) this.memberUpdated.delete(key)
    }
  }

  setFriendAddRequest(flag, approve, remark, block) { return this.requests.decide('friend', flag, approve, remark, block) }
  setGroupAddRequest(flag, approve, reason, block) { return this.requests.decide('group', flag, approve, reason, block) }
  setGroupBan(gid, uid, duration) { return this.pickMember(gid,uid).mute(duration) }
  setGroupWholeBan(gid, enable) { return this.pickGroup(gid).muteAll(enable) }
  setGroupKick(gid, uid, reject=false, message='') { return this.pickMember(gid,uid).kick(message,reject) }
  setGroupAdmin(gid, uid, enable) { return this.pickMember(gid,uid).setAdmin(enable) }
  setGroupCard(gid, uid, card) { return this.pickMember(gid,uid).setCard(card) }
  setGroupSpecialTitle(gid, uid, title, duration) { return this.pickMember(gid,uid).setTitle(title,duration) }
  setGroupName(gid, name) { return this.pickGroup(gid).setName(name) }
  setGroupLeave(gid) { return this.pickGroup(gid).quit() }
  sendGroupPoke(gid, uid) { return this.pickMember(gid,uid).poke() }
  acquireGfs(gid) { return this.pickGroup(gid).fs }
  async onceQuery(key, fn) {
    if (this.inflight.has(key)) return this.inflight.get(key)
    const promise = Promise.resolve().then(fn).finally(() => this.inflight.delete(key))
    this.inflight.set(key, promise)
    return promise
  }

  async getGroupMemberInfo(groupId, userId, noCache = false) {
    const group_id = qqId(groupId), user_id = qqId(userId), key = `${group_id}:${user_id}`
    const old = this.getMemberInfo(group_id, user_id)
    if (!noCache && old && Date.now() - (this.memberUpdated.get(key) || 0) < (this.config.cache?.memberTtlMs ?? 300000)) return old
    return this.onceQuery(`member:${key}:${noCache?'fresh':'cached'}`, async () => {
      const started = Date.now()
      const info = await this.api('get_group_member_info', { group_id, user_id, no_cache: noCache })
      if (!info || typeof info !== 'object') throw fault('INVALID_RESPONSE', '无效群成员信息')
      if (info.user_id != null && Number(info.user_id) !== user_id)
        throw fault('INVALID_RESPONSE', '群成员响应的用户不匹配')
      if (info.group_id != null && Number(info.group_id) !== group_id)
        throw fault('INVALID_RESPONSE', '群成员响应的群不匹配')
      // 查询期间若已有事件更新角色，丢弃迟到的旧响应，避免覆盖新权限。
      if ((this.memberUpdated.get(key) || 0) > started) return this.getMemberInfo(group_id, user_id) || old
      return this.rememberMember(group_id, { ...info, user_id })
    })
  }

  async getGroupMemberList(groupId, noCache = false) {
    const group_id = qqId(groupId)
    const key = `list:${group_id}`
    if (!noCache && this.gml.has(group_id) && Date.now() - (this.memberUpdated.get(key) || 0) < (this.config.cache?.memberTtlMs ?? 300000)) return this.gml.get(group_id)
    return this.onceQuery(`${key}:${noCache?'fresh':'cached'}`, async () => {
      const started = Date.now()
      const list = await this.api('get_group_member_list', { group_id, no_cache: noCache })
      if (!Array.isArray(list)) throw fault('INVALID_RESPONSE', '无效群成员列表')
      // 验证整个结果后再替换，避免失败时留下半份权限缓存。
      for (const item of list) {
        qqId(item.user_id)
        if (item.group_id != null && Number(item.group_id) !== group_id)
          throw fault('INVALID_RESPONSE', '群成员列表响应的群不匹配')
      }
      if ((this.memberUpdated.get(`list:${group_id}`) || 0) > started && this.gml.has(group_id)) return this.gml.get(group_id)
      const map = this.gml.get(group_id) || new Map()
      map.clear()
      this.gml.set(group_id, map)
      list.forEach(item => this.rememberMember(group_id, item))
      // 完整成员表以协议端返回为准，丢弃该群之前的零散缓存。
      this.memberCache.delete(group_id)
      this.memberUpdated.set(key, Date.now())
      return map
    })
  }

  pickGroup(groupId, strict=false) {
    const gid = qqId(groupId), key = `g:${gid}`
    if (strict && !this.gl.has(gid)) throw fault('GROUP_NOT_FOUND','群不在当前账号的群列表中')
    if (!this.contacts.has(key)) this.contacts.set(key, new Group(this, gid))
    return this.contacts.get(key)
  }
  pickFriend(userId, strict=false) {
    const uid = qqId(userId), key = `f:${uid}`
    if (strict && !this.fl.has(uid)) throw fault('FRIEND_NOT_FOUND','用户不在当前账号的好友列表中')
    if (!this.contacts.has(key)) this.contacts.set(key, new Friend(this, uid))
    return this.contacts.get(key)
  }
  pickUser(userId) { return this.pickFriend(userId) }
  pickMember(groupId, userId, strict=false) {
    const gid = qqId(groupId), uid = qqId(userId), key = `m:${gid}:${uid}`
    if (strict && !this.getMemberInfo(gid, uid)) throw fault('MEMBER_NOT_FOUND','成员不在当前群的成员列表中')
    if (!this.contacts.has(key)) this.contacts.set(key, new Member(this, gid, uid))
    return this.contacts.get(key)
  }
  makeForwardMsg(nodes,detail={}) {
    const f=makeForward(nodes,{uin:this.uin,nickname:this.nickname})
    Object.assign(f.data.meta.detail,typeof detail==='string'?{source:detail}:detail)
    return f
  }

  rememberMessage(message) {
    if (message.message_id == null) return
    const key = String(message.message_id)
    this.messages.delete(key)
    this.messages.set(key, message)
    while (this.messages.size > (this.config.cache?.messageLimit ?? 2000)) this.messages.delete(this.messages.keys().next().value)
  }

  async getMsg(message_id) {
    const result = await this.api('get_msg', { message_id })
    if (!result || typeof result !== 'object' || result.message == null) throw fault('INVALID_RESPONSE', 'get_msg 缺少消息内容')
    const { replyId, ...decoded } = decodeMessage(result.message,this.config.compatibility?.parseCQ)
    const message = { ...result, ...decoded, message_id: result.message_id ?? message_id, ...(replyId != null ? { source: { message_id: replyId } } : {}) }
    this.rememberMessage(message)
    return message
  }
  async deleteMsg(message_id) { await this.api('delete_msg', { message_id }); return true }
  async sendGroupMsg(groupId, content, source) { return this.send('group', qqId(groupId), content, source) }
  async sendPrivateMsg(userId, content, source) { return this.send('private', qqId(userId), content, source) }

  async send(kind, target, content, source, tempGroup) {
    if (this.client.connected === false) throw fault('ACCOUNT_NOT_READY', '账号尚未就绪，未发送')
    const session = this.client.session
    content = await content
    if (Array.isArray(content) && content.length === 1 && isForward(content[0])) content = content[0]
    if(content?.type==='node'||(Array.isArray(content)&&content.length&&content.every(item=>item?.type==='node')))
      content=this.makeForwardMsg(Array.isArray(content)?content:[content])
    const params = { [kind === 'group' ? 'group_id' : 'user_id']: target }
    if (tempGroup) params.group_id=tempGroup
    let action
    if (isForward(content)) {
      if (source && this.config.compatibility?.forwardQuote!=='node') throw fault('UNSUPPORTED_FORWARD_QUOTE', '请启用 forwardQuote: node 将引用合并为首个转发节点')
      action = kind === 'group' ? 'send_group_forward_msg' : 'send_private_forward_msg'
      params.messages = await encodeForward(content, { media: this.config.media, nestedForward: this.config.compatibility?.nestedForward })
      if(source) {
        if(params.messages.length>=200) throw fault('FORWARD_LIMIT','引用后转发超过 200 个节点')
        params.messages.unshift({type:'node',data:{id:String(identifier(sourceId(source)))}})
      }
      const detail=content.data?.meta?.detail || {}
      const sourceText=detail.source??detail.title
      for(const [key,v] of Object.entries({source:sourceText,summary:detail.summary,prompt:detail.prompt??detail.brief}))
        if(typeof v==='string'&&v.trim()) params[key]=v
      if(Array.isArray(detail.news) && detail.news.length)
        params.news=detail.news.map(v=>({text:String(v?.text??v)}))
    } else {
      action = kind === 'group' ? 'send_group_msg' : 'send_private_msg'
      params.message = await encodeMessage(content, { media: this.config.media })
      const quote = sourceId(source)
      if (quote != null && quote !== false) params.message.unshift({ type: 'reply', data: { id: String(quote) } })
      if (params.message.length === 0) throw fault('EMPTY_MESSAGE', '不能发送空消息')
    }
    if (session !== this.client.session) throw fault('DISCONNECTED', '准备消息时连接已改变，未发送', { action })
    const result = await this.api(action, params)
    if (!result || result.message_id == null) throw fault('MISSING_MESSAGE_ID', '协议端未返回 message_id，发送结果未知；未自动重试', { action })
    this.stat.sent_msg_cnt++
    return { ...result }
  }
}

class Contact {
  constructor(bot) { Object.defineProperty(this, 'bot', { value: bot }) }
  get client() { return this.bot }
  get llbot() { return contactInterface(this) }
  recallMsg(id, ...extra) {
    // 云崽的延迟撤回定时器不 await 返回值。断线时记录失败并保留主动调用方可捕获的拒绝。
    const task = (async () => {
      if (extra.length) throw fault('UNSUPPORTED_RECALL','撤回需要真实 message_id，不支持 seq/rand 组合')
      if (id && typeof id==='object') {
        if ((id.self_id!=null && Number(id.self_id)!==this.bot.uin) ||
          (id.group_id!=null && Number(id.group_id)!==this.group_id) ||
          (this.group_id==null && id.user_id!=null && Number(id.user_id)!==this.user_id && Number(id.user_id)!==this.bot.uin))
          throw fault('INVALID_ARGUMENT','撤回对象与当前账号或会话不匹配')
        id=id.message_id
      }
      return this.bot.deleteMsg(identifier(id))
    })()
    task.catch(error => this.bot.logger.warn?.('撤回失败：' + (error.code || 'API_ERROR')))
    return task
  }
  getMsg(id) { return this.bot.getMsg(id) }
  makeForwardMsg(...args) { return this.bot.makeForwardMsg(...args) }
  getForwardMsg(id) { return this.bot.getForwardMsg(id) }
  setMsgEmojiLike(...args) { return this.bot.setMsgEmojiLike(...args) }
  setReaction(...args) { return this.setMsgEmojiLike(...args) }
}

class User extends Contact {
  get uid() { return this.user_id }
  asFriend(strict=false) { return this.bot.pickFriend(this.user_id,strict) }
  asMember(gid,strict=false) { return this.bot.pickMember(gid,this.user_id,strict) }
  getSimpleInfo() { return simpleInfo(this.bot,this.user_id) }
  markRead(time) { return markRead(this.bot,'private',this.user_id,time) }
  async getChatHistory(time=0,count=20) {
    if (this.temp_group_id != null) throw fault('HISTORY_POSITION_UNKNOWN','临时私聊历史无法安全定位，未降级到普通好友会话')
    if(!Number.isSafeInteger(time)||time<0||!Number.isSafeInteger(count)||count<1)
      throw fault('INVALID_ARGUMENT','需要非负时间戳和有效条数')
    const size=Math.min(20,count)
    if(!time) return this.bot.getFriendMsgHistory(this.user_id,0,size)
    const rows=await this.bot.getFriendMsgHistory(this.user_id,0,100)
    if(rows.some(r=>!Number.isFinite(r.time))) throw fault('HISTORY_POSITION_UNKNOWN','私聊记录缺少时间戳')
    const before=rows.filter(r=>r.time<=time)
    if(rows.length===100 && before.length<size) throw fault('HISTORY_POSITION_UNKNOWN','时间超出可定位窗口')
    return before.slice(-size)
  }
}

class Friend extends User {
  constructor(bot, userId) { super(bot); this.user_id = userId }
  get info() { return this.bot.fl.get(this.user_id) || this.bot.sl.get(this.user_id) || { user_id: this.user_id } }
  get nickname() { return this.info.nickname || String(this.user_id) }
  get sex() { return this.info.sex }
  get class_id() { return this.info.class_id }
  get class_name() { return this.info.class_name??this.bot.classes.get(this.class_id) }
  thumbUp(times=1) { return this.bot.sendLike(this.user_id,times) }
  sendLike(times) { return this.thumbUp(times) }
  async getFileUrl(id) {
    const data=await this.bot.api('get_private_file_url',{file_id:String(identifier(id))})
    if(!data?.url) throw fault('INVALID_RESPONSE','缺少私聊文件链接')
    return data.url
  }
  get remark() { return this.info.remark ?? this.nickname }
  getAvatarUrl(size) { return avatar(this.user_id, size) }
  sendMsg(content, source) { return this.bot.sendPrivateMsg(this.user_id, content, source) }
  sendFile(file, name, callback) { return upload(this.bot, { user_id:this.user_id }, file, name, callback) }
  async forwardFile(fid,groupId=0) {
    const gid=groupId===0?0:qqId(groupId)
    const session=this.bot.client.session
    const file=gid?await this.bot.pickGroup(gid).fs.stat(fid):undefined
    if(session!==this.bot.client.session) throw fault('DISCONNECTED','连接已改变')
    if(file?.is_dir) throw fault('INVALID_ARGUMENT','不能转发目录')
    return transfer(this.bot,{user_id:this.user_id},fid,gid,file?.name,file?.busid)
  }
  async poke(self=false) {
    if (boolean(self)) throw fault('UNSUPPORTED_POKE','不支持私聊戳自己')
    await this.bot.api('friend_poke', { user_id:this.user_id })
    return true
  }
  async getInfo() {
    const info = await this.bot.api('get_stranger_info', { user_id: this.user_id })
    if (Number(info?.user_id)!==this.user_id) throw fault('INVALID_RESPONSE','用户与查询对象不符')
    if (this.bot.fl.has(this.user_id)) this.bot.fl.set(this.user_id, { ...this.info, ...info })
    return info
  }
}

class Group extends Contact {
  constructor(bot, groupId) { super(bot); this.group_id = groupId; this.fs = new GroupFiles(this) }
  get gid() { return this.group_id }
  async getFileUrl(fid) { return (await this.fs.download(fid)).url }
  markRead(seq=0) { return markRead(this.bot,'group',this.group_id,seq) }
  sendFile(...args) { return this.fs.upload(...args) }
  muteMember(uid, duration=600) { return this.pickMember(uid).mute(duration) }
  kickMember(uid, msg, block) { return this.pickMember(uid).kick(msg, block) }
  pokeMember(uid) { return this.pickMember(uid).poke() }
  setAdmin(uid, enable) { return this.pickMember(uid).setAdmin(enable) }
  setCard(uid, card) { return this.pickMember(uid).setCard(card) }
  setTitle(uid, title, duration) { return this.pickMember(uid).setTitle(title,duration) }
  get all_muted() { return this.info.all_muted === true }
  async muteAll(enable=true) {
    await this.bot.api('set_group_whole_ban',{ group_id:this.group_id, enable:boolean(enable) })
    this.bot.gl.set(this.group_id,{...this.info,all_muted:enable})
    return true
  }
  async setName(name) {
    if (!text(name).trim()) throw fault('INVALID_ARGUMENT','群名不能为空')
    await this.bot.api('set_group_name',{ group_id:this.group_id, group_name:name })
    this.bot.gl.set(this.group_id,{...this.info,group_name:name})
    return true
  }
  async quit() {
    await this.bot.api('set_group_leave',{ group_id:this.group_id,is_dismiss:false })
    this.bot.forgetMember(this.group_id,this.bot.uin)
    return true
  }
  get info() { return this.bot.gl.get(this.group_id) || { group_id: this.group_id } }
  get name() { return this.info.group_name || String(this.group_id) }
  get group_name() { return this.name }
  get member_count() { return this.info.member_count ?? 0 }
  get max_member_count() { return this.info.max_member_count ?? 0 }
  get is_owner() { return this.pickMember(this.bot.uin).is_owner }
  get is_admin() { return this.pickMember(this.bot.uin).is_admin }
  get mute_left() {
    const until = Number(this.pickMember(this.bot.uin).info.shut_up_timestamp || 0)
    return Math.max(0, until - Math.floor(Date.now() / 1000))
  }
  sendMsg(content, source) { return this.bot.sendGroupMsg(this.group_id, content, source) }
  pickMember(userId, strict=false) { return this.bot.pickMember(this.group_id, userId, strict) }
  getMemberMap(noCache = false) { return this.bot.getGroupMemberList(this.group_id, noCache) }
  getAvatarUrl(size = 640) { return `https://p.qlogo.cn/gh/${this.group_id}/${this.group_id}/${size}` }
  async getInfo(noCache = false) {
    const info = await this.bot.api('get_group_info', { group_id: this.group_id, no_cache: noCache })
    if (!info || typeof info !== 'object') throw fault('INVALID_RESPONSE', '无效群信息')
    this.bot.gl.set(this.group_id, { ...this.info, ...info })
    return this.info
  }
}

class Member extends User {
  constructor(bot, groupId, userId) { super(bot); this.group_id = groupId; this.user_id = userId }
  get gid() { return this.group_id }
  get group() { return this.bot.pickGroup(this.group_id) }
  get title() { return this.info.title }
  getFileUrl(fid) { return this.asFriend().getFileUrl(fid) }
  get mute_left() {
    const until=Number(this.info.shut_up_timestamp ?? this.info.shutup_time)
    return Number.isFinite(until) ? Math.max(0,until-Math.floor(Date.now()/1000)) : 0
  }
  async write(action, params, patch) {
    await this.bot.api(action,{group_id:this.group_id,user_id:this.user_id,...params})
    if (patch) this.bot.rememberMember(this.group_id,{user_id:this.user_id,...patch})
    return true
  }
  async mute(duration=1800) {
    if (!Number.isSafeInteger(duration) || duration<0 || duration>2592000) throw fault('INVALID_DURATION','禁言时长应为 0–2592000 秒')
    await this.write('set_group_ban',{duration},{shut_up_timestamp:duration ? Math.floor(Date.now()/1000)+duration : 0})
  }
  async kick(msg='', block=false) {
    const params = { reject_add_request:boolean(block) }
    if (text(msg)) params.message = msg
    await this.write('set_group_kick',params)
    this.bot.forgetMember(this.group_id,this.user_id)
    return true
  }
  async setCard(card='') { return this.write('set_group_card',{card:text(card)},{card}) }
  async setAdmin(enable=true) { return this.write('set_group_admin',{enable:boolean(enable)},{role:enable?'admin':'member'}) }
  async setTitle(title='', duration=-1) {
    if (!Number.isSafeInteger(duration) || duration < -1) throw fault('INVALID_DURATION','无效头衔时长')
    return this.write('set_group_special_title',{special_title:text(title),duration},{title})
  }
  poke() { return this.write('group_poke',{}) }
  thumbUp(times=1) { return this.bot.sendLike(this.user_id,times) }
  sendTempMsg(content,source) { return this.bot.sendTempMsg(this.group_id,this.user_id,content,source) }
  renew() { return this.getInfo(true) }
  get info() { return this.bot.getMemberInfo(this.group_id, this.user_id) || { group_id: this.group_id, user_id: this.user_id } }
  get _info() { return ['owner', 'admin', 'member'].includes(this.info.role) ? this.info : undefined }
  get nickname() { return this.info.nickname || String(this.user_id) }
  get card() { return this.info.card || this.nickname }
  get is_owner() { return this.info.role === 'owner' }
  get is_admin() { return this.info.role === 'admin' || this.is_owner }
  get is_friend() { return this.bot.fl.has(this.user_id) }
  getAvatarUrl(size) { return avatar(this.user_id, size) }
  getInfo(noCache = false) { return this.bot.getGroupMemberInfo(this.group_id, this.user_id, noCache) }
  sendMsg(content, source) { return this.bot.sendPrivateMsg(this.user_id, content, source) }
}

installMethods(LLBot.prototype,botMethods)
installMethods(User.prototype,userMethods)
installMethods(Friend.prototype,friendMethods)
installMethods(Group.prototype,groupMethods)
