import { parseCQ } from './cq.js'
import { transcode } from './transcode.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { fault } from '../util.js'

const forwardType = 'llbot-forward'
const supported = new Set(['text', 'at', 'image', 'face', 'record', 'video', 'json', 'xml', 'reply', 'file', 'forward', 'dice', 'rps', 'shake', 'contact', 'location', 'music', 'share', 'poke', 'mface', 'markdown', 'keyboard'])
const id = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : value
const dataOf = segment => segment.data && typeof segment.data === 'object' && !Buffer.isBuffer(segment.data) ? segment.data : segment

export function decodeMessage(segments,cq=false) {
  if (cq && typeof segments==='string') segments=parseCQ(segments)
  if (typeof segments === 'string') segments = [{ type: 'text', data: { text: segments } }]
  if (!Array.isArray(segments)) throw fault('INVALID_MESSAGE', 'OneBot message 必须是消息段数组或文本')
  const message = []
  let raw_message = '', replyId
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object') continue
    const { type } = segment
    const data = dataOf(segment)
    if (type === 'reply') { replyId = data.id; continue }
    const item = { ...data, type }
    if (typeof data.type === 'string' && data.type !== type) item.subType = data.type
    delete item.data
    if (type === 'text') { item.text = String(data.text ?? ''); raw_message += item.text }
    else if (type === 'at') { item.qq = data.qq === 'all' ? 'all' : id(data.qq); raw_message += `[at:${item.qq}]` }
    else if (type === 'json' || type === 'xml') { item.data = data.data ?? segment.data; raw_message += `[${type}]` }
    else if(type==='dice'||type==='rps') { item.id=data.result??data.id; raw_message+='['+type+']' }
    else if (type === 'file') { item.name = data.name ?? data.file; item.fid = data.fid ?? data.file_id; raw_message += '[文件]' }
    else { raw_message += `[${type}]` }
    message.push(item)
  }
  return { message, raw_message, ...(replyId != null ? { replyId } : {}) }
}

function sharedUri(filename, mappings) {
  const windows = /^[A-Za-z]:[\\/]/.test(filename)
  const platformPath = windows ? path.win32 : path
  const absolute = platformPath.resolve(filename)
  for (const mapping of mappings) {
    const from = platformPath.resolve(mapping.from)
    const relative = platformPath.relative(from, absolute)
    if (relative.startsWith(`..${platformPath.sep}`) || relative === '..' || platformPath.isAbsolute(relative)) continue
    const target = mapping.to.replace(/\\/g, '/').replace(/\/$/, '') + (relative ? '/' + relative.replace(/\\/g, '/') : '')
    const uri = new URL('file:///')
    uri.pathname = /^[A-Za-z]:\//.test(target) ? `/${target}` : target
    return uri.href
  }
  return pathToFileURL(absolute).href
}

export async function mediaFile(input, media) {
  const limit = media.inlineLimitBytes ?? 5242880
  // 渲染器可能返回 Uint8Array 的视图。只读取有效区间，避免误发同一底层缓冲区的其他内容。
  if (input instanceof Uint8Array && !Buffer.isBuffer(input)) input = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (input instanceof ArrayBuffer) input = Buffer.from(input)
  if (typeof input === 'string' && /^data:(?:image\/(?:png|jpe?g|webp|gif)|audio\/[\w.+-]+|video\/[\w.+-]+);base64,/i.test(input)) {
    input = 'base64://' + input.slice(input.indexOf(',') + 1)
  }
  if (Buffer.isBuffer(input)) {
    if (input.length > limit) throw fault('MEDIA_TOO_LARGE', '媒体超过 inlineLimitBytes；请使用可访问 URL 或配置共享路径')
    return `base64://${input.toString('base64')}`
  }
  if (typeof input !== 'string' || !input) throw fault('INVALID_MEDIA', '媒体需要 Buffer、URL 或文件路径')
  if (/^https?:\/\//i.test(input)) return input
  if (input.startsWith('base64://')) {
    const encoded = input.slice(9)
    if (!encoded || !/^(?:[A-Za-z0-9+/]+)={0,2}$/.test(encoded) || encoded.replace(/=+$/, '').length % 4 === 1 || (encoded.endsWith('=') && encoded.length % 4 !== 0)) throw fault('INVALID_MEDIA', '无效 Base64 媒体')
    if (Buffer.byteLength(encoded, 'base64') > limit) throw fault('MEDIA_TOO_LARGE', 'Base64 媒体超过 inlineLimitBytes')
    return input
  }
  if (/^[A-Za-z][\w+.-]*:/.test(input) && !/^[A-Za-z]:[\\/]/.test(input) && !input.startsWith('file:')) throw fault('INVALID_MEDIA', '不支持此媒体 URI 协议')
  const filename = input.startsWith('file:') ? fileURLToPath(input) : input
  if (media.localFiles === 'shared') return sharedUri(filename, media.pathMappings ?? [])
  const handle = await fs.open(filename, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw fault('INVALID_MEDIA', '媒体路径不是普通文件')
    if (stat.size > limit) throw fault('MEDIA_TOO_LARGE', '本地媒体超过 inlineLimitBytes')
    // 限制实际读取量，防止文件在 stat 后增长导致无限读入。
    const chunks = []
    let total = 0
    for await (const chunk of handle.createReadStream()) {
      total += chunk.length
      if (total > limit) throw fault('MEDIA_TOO_LARGE', '本地媒体超过 inlineLimitBytes')
      chunks.push(chunk)
    }
    return `base64://${Buffer.concat(chunks).toString('base64')}`
  } finally { await handle.close() }
}

export function isForward(content) { return content?.type === forwardType && Array.isArray(content.nodes) }

export function makeForward(nodes, { uin, nickname } = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) throw fault('INVALID_FORWARD', '合并转发至少需要一个节点')
  return { type: forwardType, nodes, defaults: { uin, nickname }, data: { meta: { detail: { news: [] } } } }
}

export async function encodeMessage(input, options = {}) {
  const output = []
  const walk = async value => {
    value = await value
    if (value == null || value === false) return
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) value = { type: 'image', file: value }
    if (Array.isArray(value)) { for (const entry of value) await walk(entry); return }
    if (typeof value === 'string' || typeof value === 'number') { output.push({ type: 'text', data: { text: String(value) } }); return }
    if (isForward(value) || value?.type === 'node') throw fault('UNSUPPORTED_NESTED_FORWARD', '请单独使用 makeForwardMsg 或设置嵌套转发策略')
    if(value?.type==='sface') value={type:'face',id:value.id}
    if(value?.type==='bface' && value.emoji_id && value.emoji_package_id && value.key) value={...value,type:'mface'}
    if(value?.type==='flash'||(value?.type==='image'&&(value.data?.type==='flash'||value.subType==='flash')))
      throw fault('UNSUPPORTED_SEGMENT','当前协议端不保证闪照语义，已拒绝发送')
    if(value?.type==='share'||value?.type==='location') {
      const item=dataOf(value)
      const fields=value.type==='share'?[item.title,item.content,item.url]:[item.title,item.address,item.lat,item.lng]
      const text=fields.filter(v=>v!=null&&v!=='').join(' ')
      if(!text) throw fault('INVALID_ARGUMENT','分享或位置消息缺少内容')
      return walk(text)
    }
    if (!value || typeof value !== 'object' || !supported.has(value.type)) throw fault('UNSUPPORTED_SEGMENT', `不支持的消息段：${String(value?.type ?? typeof value)}`)
    const type = value.type
    const source = dataOf(value)
    const data = { ...source }
    if(source===value) delete data.type
    if(type==='dice'||type==='rps') {
      const result=source.result??source.id
      delete data.id
      if(result!=null&&Number(result)!==0) {
        if(!Number.isInteger(Number(result))||Number(result)<1||Number(result)>(type==='dice'?6:3))
          throw fault('INVALID_ARGUMENT','骰子或猜拳点数无效')
        data.result=Number(result)
      }
    }
    if (type === 'text') data.text = String(source.text ?? '')
    if (type === 'at') {
      // icqq segment.at('123') 把字符串放在 id 中并令 qq 为 0。
      const qq = source.qq === 0 ? source.id : source.qq
      if (qq !== 'all' && !/^[1-9]\d*$/.test(String(qq))) throw fault('INVALID_ID', 'at 需要 QQ 号或 all')
      data.qq = String(qq)
      delete data.id
    }
    if (type === 'reply') data.id = String(source.id)
    if (type === 'json' || type === 'xml') {
      const original = source !== value && Object.hasOwn(source, 'data') ? source.data : value.data
      return output.push({ type, data: { data: typeof original === 'string' ? original : JSON.stringify(original) } })
    }
    if (['image', 'record', 'video'].includes(type)) {
      const local = source.file instanceof Uint8Array || source.file instanceof ArrayBuffer || (typeof source.file === 'string' && /^(?:base64:\/\/|data:)/i.test(source.file))
      const file = local ? source.file : /^https?:\/\//i.test(source.url || '') ? source.url : source.file ?? source.url
      data.file = await mediaFile(file, options.media ?? {})
      if (options.media?.transcode && type!=='image') data.file=await transcode(data.file,type,options.media.inlineLimitBytes)
      delete data.url
    }
    if (type === 'file') throw fault('UNSUPPORTED_FILE_UPLOAD', '请单独使用 sendFile 或 group.fs.upload，不能与正文混发')
    // forward 是已有 resid 的消息段，不等于创建自定义合并转发。
    if (type === 'forward' && !data.id) throw fault('INVALID_FORWARD', '转发消息段缺少 id')
    output.push({ type, data })
  }
  await walk(input)
  return output
}

export async function encodeForward(forward, options = {}, depth = 0, budget = { left: 200 }) {
  if (!isForward(forward)) throw fault('INVALID_FORWARD', '无效合并转发对象')
  if (depth > 4) throw fault('FORWARD_LIMIT','转发嵌套超过 4 层或存在循环')
  const result = []
  for (const node of forward.nodes) {
    if (--budget.left < 0) throw fault('FORWARD_LIMIT','合并转发超过 200 个节点')
    if (!node || typeof node !== 'object') throw fault('INVALID_FORWARD', '无效转发节点')
    const data = node.type === 'node' ? dataOf(node) : node
    if (data.id != null && data.content == null && data.message == null) {
      result.push({ type: 'node', data: { id: String(data.id) } })
      continue
    }
    const uin = data.uin ?? data.user_id ?? forward.defaults.uin
    const name = data.name ?? data.nickname ?? forward.defaults.nickname ?? String(uin)
    if (uin == null) throw fault('INVALID_FORWARD', '转发节点缺少 user_id/uin')
    const raw = await (data.content ?? data.message)
    let content = []
    const start = result.length
    const flush = () => {
      if (content.length) result.push({ type:'node', data:{ uin:String(uin), name:String(name), content } })
      content = []
    }
    for (const part of Array.isArray(raw) ? raw : [raw]) {
      const item = await part
      if (!isForward(item) && item?.type !== 'node') {
        content.push(...await encodeMessage(item, options))
        continue
      }
      if (!['flatten','nodes'].includes(options.nestedForward)) throw fault('UNSUPPORTED_NESTED_FORWARD','嵌套转发未启用，可设置 nestedForward 为 flatten')
      const inner = isForward(item) ? item : makeForward([item],forward.defaults)
      const children = await encodeForward(inner, options, depth+1, budget)
      if (options.nestedForward === 'flatten') { flush(); result.push(...children) }
      else content.push(...children)
    }
    flush()
    if (result.length === start) throw fault('INVALID_FORWARD', '转发节点内容不能为空')
    if (result.length > 200) throw fault('FORWARD_LIMIT','展开后超过 200 个节点')
  }
  return result
}
