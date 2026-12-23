import { readFileSync } from 'node:fs'
import { fault } from '../util.js'

const entries=Object.entries(JSON.parse(readFileSync(new URL('./catalog.json',import.meta.url),'utf8')))
const metadata=new Map(entries.map(([name,[category,hint,reason]])=>[name,Object.freeze({
  name,category,parameters:hint,available:!reason,reason
})]))
const list=Object.freeze([...metadata.values()])

const scoped=new WeakMap()
export function contactInterface(contact) {
  if(scoped.has(contact)) return scoped.get(contact)
  const actions=Object.create(null)
  const group=contact.group_id, user=contact.user_id
  for(const {name,parameters,reason} of list) {
    const fields=parameters.split(' ')
    const gid=fields.includes('group_id'), uid=fields.includes('user_id')
    if(reason || !(gid||uid) || (gid && !group) || (!gid && !user) ||
      (group && user && !(gid&&uid))) continue
    const fixed={...(gid?{group_id:group}:{}),...(uid&&user?{user_id:user}:{})}
    actions[name]=async (params={})=>{
      if(!params || typeof params!=='object'||Array.isArray(params))
        throw fault('INVALID_ARGUMENT','请传入参数对象')
      for(const key of Object.keys(fixed)) {
        if(Object.hasOwn(params,key)&&String(params[key])!==String(fixed[key]))
          throw fault('INVALID_ARGUMENT','不能覆盖已绑定的会话身份')
      }
      if(!gid && params.group_id!=null) throw fault('INVALID_ARGUMENT','私聊入口不能切换到群聊')
      return contact.bot.llbot.actions[name]({...params,...fixed})
    }
  }
  const result=Object.freeze({actions:Object.freeze(actions)})
  scoped.set(contact,result)
  return result
}

// 与 llbot.call 共用账号的连接和错误处理。仅提供给业务代码，不注册聊天指令。
export function actionInterface(bot) {
  const actions=Object.create(null)
  for(const {name,reason} of list) {
    actions[name]=async (params={})=>{
      if(reason) throw fault('UNSUPPORTED_ACTION',reason,{action:name})
      if(!params || typeof params!=='object'||Array.isArray(params))
        throw fault('INVALID_ARGUMENT','请传入 OneBot 参数对象')
      return bot.api(name,params)
    }
  }
  return {actions:Object.freeze(actions),listActions:()=>list,describe:name=>metadata.get(name)}
}
