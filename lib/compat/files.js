import { createWriteStream } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { identifier } from './extensions.js'
import path from 'node:path'
import { fault } from '../util.js'
import { mediaFile } from '../message/index.js'

const issued=new WeakMap()
function track(stat,bot,gid) {
  if(!stat.is_dir) issued.set(stat,{bot,gid,fid:stat.fid,name:stat.name,busid:stat.busid,session:bot.client.session})
  return stat
}
// 只采用当前会话刚查询的地址，不能通过传入文件条目指定 URL 或协议端本地路径。
export async function transfer(bot,target,fid,gid=0,name,busid) {
  if(typeof fid!=='string'||!fid.trim()) throw fault('INVALID_ARGUMENT','缺少文件 ID')
  const session=bot.client.session
  if(!name&&!gid) name=(await bot.api('get_file',{file_id:fid,download:false}))?.file_name
  if(session!==bot.client.session) throw fault('DISCONNECTED','文件查询期间连接已改变')
  const data=gid ? await bot.pickGroup(gid).fs.download({fid,busid}) : await bot.api('get_private_file_url',{file_id:fid})
  if(session!==bot.client.session) throw fault('DISCONNECTED','文件查询期间连接已改变')
  let url
  try { url=new URL(data?.url) } catch { throw fault('INVALID_RESPONSE','文件地址无效') }
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)
    throw fault('INVALID_RESPONSE','协议端未提供可转发的 HTTP(S) 文件链接')
  return upload(bot,target,url.href,name||'file.bin',undefined,session)
}

function fileName(file, name) {
  if (name == null && typeof file === 'string' && !file.startsWith('base64://')) {
    const value = /^(https?|file):/i.test(file) ? decodeURIComponent(new URL(file).pathname) : file
    name = path.win32.basename(value)
  }
  name ??= 'file.bin'
  if (typeof name !== 'string' || !name.trim() || /[\\/\x00-\x1f]/.test(name) || ['.','..'].includes(name)) throw fault('INVALID_FILE_NAME','需要不含路径的文件名')
  return name
}

function asStat(f, parent = '/') {
  if (!f || typeof f !== 'object') throw fault('INVALID_RESPONSE','无效的群文件条目')
  const dir = f.folder_id != null && f.file_id == null
  const fid = dir ? f.folder_id : f.file_id ?? f.fid
  if (typeof fid !== 'string' || !fid) throw fault('INVALID_RESPONSE','文件信息中缺少有效 ID')
  const base = { ...f, fid, pid:f.pid ?? f.parent_directory ?? parent, name:f.file_name ?? f.folder_name ?? f.name, is_dir:dir,
    user_id:f.uploader ?? f.creator ?? f.user_id, create_time:f.upload_time ?? f.create_time }
  return dir ? { ...base, file_count:f.total_file_count } : { ...base, size:f.file_size ?? f.size }
}

export async function upload(bot, target, file, name, callback, session=bot.client.session) {
  if (bot.client.connected === false) throw fault('ACCOUNT_NOT_READY','未连接，未上传文件')
  const group = target.group_id != null
  const action = group ? 'upload_group_file' : 'upload_private_file'
  const filename = fileName(file, name)
  const input = file instanceof Uint8Array ? Buffer.from(file.buffer,file.byteOffset,file.byteLength) : file
  const progress=value=>{
    if (typeof callback==='function') {
      try { callback(value) } catch { bot.logger.warn?.('文件上传进度回调异常') }
    }
  }
  progress('0.00')
  const encoded = await mediaFile(input, bot.config.media ?? {})
  progress('50.00')
  if (session !== bot.client.session) throw fault('DISCONNECTED','准备文件时连接发生变化，未上传')
  const result = await bot.api(action, { ...target, name:filename, file:encoded })
  const fid = result?.file_id ?? result?.fid
  if (typeof fid !== 'string' || !fid) throw fault('MISSING_FILE_ID','协议端未返回文件 ID，上传结果未知，未自动重试',{action})
  progress('100.00')
  return group ? track(asStat({...result,pid:target.folder||'/', name:filename, size:result.file_size ?? (Buffer.isBuffer(input) ? input.length : undefined)}),bot,target.group_id) : fid
}

export class GroupFiles {
  get client() { return this.group.bot }
  constructor(group) {
    Object.defineProperty(this,'group',{value:group})
    this.group_id = this.gid = group.group_id
  }
  async forward(file,pid='/',name) {
    const source=issued.get(file)
    if(!source||source.bot!==this.group.bot||source.session!==this.group.bot.client.session)
      throw fault('INVALID_ARGUMENT','请使用当前账号本次会话取得的真实群文件条目')
    if(typeof pid!=='string'||!pid) throw fault('INVALID_ARGUMENT','缺少目标目录')
    return transfer(source.bot,{group_id:this.gid,...(pid==='/'?{}:{folder:pid})},
      source.fid,source.gid,name??source.name,source.busid)
  }
  forwardOfflineFile(fid,name) { return transfer(this.group.bot,{group_id:this.gid},fid,0,name) }
  async upload(file, pid='/', name, callback) {
    if (typeof pid !== 'string') throw fault('INVALID_ARGUMENT','无效目录 ID')
    return upload(this.group.bot, {group_id:this.gid,...(pid && pid!=='/'?{folder:pid}:{})}, file, name, callback)
  }
  async ls(pid='/', start=0, limit=100) {
    if (typeof pid !== 'string' || !Number.isSafeInteger(start) || start<0 || !Number.isSafeInteger(limit) || limit<0) throw fault('INVALID_ARGUMENT','无效的群文件列表参数')
    const root = !pid || pid === '/'
    const data = await this.group.bot.api(root?'get_group_root_files':'get_group_files_by_folder',
      {group_id:this.gid, ...(root?{}:{folder_id:pid})})
    const { files = [], folders = [] } = data ?? {}
    if ((data?.files == null && data?.folders == null) || !Array.isArray(files) || !Array.isArray(folders)) throw fault('INVALID_RESPONSE','无效的群文件列表')
    const list = [...folders,...files]
    return list.slice(start,start+limit).map(f=>track(asStat(f,pid),this.group.bot,this.gid))
  }
  dir(...args) { return this.ls(...args) }
  call(action,params={}) { return this.group.bot.api(action,{group_id:this.gid,...params}) }
  df() { return this.call('get_group_file_system_info') }
  async mkdir(name) {
    const folder_name=fileName(null,identifier(name))
    const data=await this.call('create_group_file_folder',{name:folder_name})
    if(!data?.folder_id) throw fault('INVALID_RESPONSE','未返回文件夹 ID')
    return asStat({...data,folder_name})
  }
  async entries() {
    const list=await this.ls('/',0,Number.MAX_SAFE_INTEGER)
    const all=[...list]
    for(const f of list) if(f.is_dir) all.push(...await this.ls(f.fid,0,Number.MAX_SAFE_INTEGER))
    return all
  }
  async search(keyword) {
    const needle=String(identifier(keyword)).toLowerCase()
    return (await this.entries()).filter(f=>f.name?.toLowerCase().includes(needle))
  }
  async stat(file) {
    const id=String(identifier(file?.fid??file?.file_id??file?.folder_id??file))
    if(id==='/') throw fault('INVALID_ARGUMENT','请指定具体群文件或文件夹')
    const item=(await this.entries()).find(f=>f.fid===id)
    if(!item) throw fault('FILE_NOT_FOUND','未找到群文件或文件夹')
    return item
  }
  async change(file,build) {
    const session=this.group.bot.client.session
    const entry=await this.stat(file)
    const [action,params]=build(entry)
    if(session!==this.group.bot.client.session) throw fault('DISCONNECTED','查询文件后连接已改变')
    await this.call(action,params)
    return true
  }
  async rename(file,name) {
    await this.change(file,f=>{
      const value=fileName(null,identifier(name))
      return f.is_dir?['rename_group_file_folder',{folder_id:f.fid,new_folder_name:value}]:
        ['rename_group_file',{file_id:f.fid,current_parent_directory:f.pid,new_name:value}]
    })
  }
  move(file,target='/') {
    return this.change(file,f=>{
      if(f.is_dir) throw fault('INVALID_ARGUMENT','不能移动文件夹')
      return ['move_group_file',{file_id:f.fid,parent_directory:f.pid,target_directory:String(identifier(target))}]
    })
  }
  async mv(file,target) {
    if(typeof target!=='string'||!target.trim()) throw fault('INVALID_ARGUMENT','需要目标文件夹 ID')
    await this.move(file,target)
  }
  async rm(file) {
    await this.change(file,f=>f.is_dir?['delete_group_folder',{folder_id:f.fid}]:
      ['delete_group_file',{file_id:f.fid,busid:identifier(f.busid)}])
  }
  async saveAs(file,destination,{allowedOrigins=[],maxBytes=67108864,signal}={}) {
    const {url}=await this.download(file)
    const u=new URL(url)
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password||!Array.isArray(allowedOrigins)||!allowedOrigins.includes(u.origin))
      throw fault('UNTRUSTED_ORIGIN','请显式指定允许的下载来源')
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1) throw fault('INVALID_ARGUMENT','下载大小上限无效')
    const response=await fetch(u,{redirect:'error',signal:signal??AbortSignal.timeout(60000)})
    if(!response.ok||!response.body||Number(response.headers.get('content-length'))>maxBytes) {
      await response.body?.cancel()
      throw fault('DOWNLOAD_FAILED','文件不可用或超过上限')
    }
    let bytes=0,created=false
    const out=createWriteStream(destination,{flags:'wx',mode:0o600})
    out.on('open',()=>{created=true})
    const limit=new Transform({transform(chunk,_,done){
      bytes+=chunk.length
      if(bytes>maxBytes) return done(fault('MEDIA_TOO_LARGE','下载超过上限'))
      done(null,chunk)
    }})
    try { await pipeline(response.body,limit,out);return {bytes} }
    catch(e) { if(created) await unlink(destination).catch(()=>{});throw e }
  }
  async download(file) {
    const fid = typeof file === 'string' ? file : file?.fid ?? file?.file_id
    if (typeof fid !== 'string' || !fid) throw fault('INVALID_ARGUMENT','缺少群文件 ID')
    const data = await this.group.bot.api('get_group_file_url',{ group_id:this.gid,file_id:fid,...(file?.busid!=null?{busid:file.busid}:{}) })
    if (typeof data?.url !== 'string' || !/^(https?|file):\/\//i.test(data.url)) throw fault('INVALID_RESPONSE','协议端没有返回可识别的文件链接')
    return { ...(typeof file === 'object'?file:{}), ...data, fid }
  }
}
