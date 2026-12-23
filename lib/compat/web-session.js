// icqq getters are synchronous. Only explicitly configured, verified accounts warm this cache.
// Keep values out of the bot, config, diagnostics, enumeration and serialized errors.
const active=new WeakMap()
const lifetime=300_000

function valid(bot,state) {
  return state && state.session===bot.client.session && state.uin===bot.uin &&
    bot.isOnline() && bot.config.account?.expectedSelfId===bot.uin
}

export function clearSession(bot) {
  const state=active.get(bot)
  if(state) {
    state.values.clear()
    state.token=0
    active.delete(bot)
  }
}

function read(bot,state,key) {
  if(active.get(bot)!==state || !valid(bot,state) || Date.now()>=state.expires) return ''
  return state.values.get(key)??''
}

export function sessionView(bot) {
  const state=active.get(bot)
  if(!valid(bot,state)) return Object.freeze(Object.create(null))
  return state.view
}
export function csrfValue(bot) {
  const state=active.get(bot)
  return valid(bot,state)&&Date.now()<state.expires ? state.token : 0
}

export async function refreshSession(bot) {
  const domains=bot.config.compatibility?.webSessionDomains
  if(!domains?.length || !bot.uin || bot.config.account?.expectedSelfId!==bot.uin || !bot.isOnline()) return false
  let state=active.get(bot)
  if(!valid(bot,state)) {
    clearSession(bot)
    state={uin:bot.uin,session:bot.client.session,values:new Map(),expires:0,token:0,view:Object.create(null)}
    active.set(bot,state)
    for(const domain of domains) Object.defineProperty(state.view,domain,{get:()=>read(bot,state,domain)})
    Object.freeze(state.view)
  }
  if(state.pending) return state.pending
  state.pending=(async()=>{
    try {
      const [token,...items]=await Promise.all([
        bot.api('get_csrf_token',{}),
        ...domains.map(domain=>bot.api('get_cookies',{domain}))
      ])
      if(active.get(bot)!==state||!valid(bot,state)) return false
      if(!Number.isSafeInteger(token?.token)||token.token<=0||
        items.some(item=>typeof item?.cookies!=='string'||!item.cookies.trim())) {
        clearSession(bot)
        return false
      }
      state.values=new Map(domains.map((name,i)=>[name,items[i].cookies]))
      state.token=token.token
      state.expires=Date.now()+lifetime
      return true
    } catch {
      if(active.get(bot)===state) clearSession(bot)
      return false
    } finally {state.pending=null}
  })()
  return state.pending
}
