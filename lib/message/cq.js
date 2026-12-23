// 仅解析协议端传来的字符串。普通出站文本永远不自动解释为指令。
const names = new Set(['text','at','face','image','reply','record','video','forward','json','xml','file','dice','rps','poke','music','share','location','contact','mface','markdown'])
const unescapeCQ = (s,param=false) => (param?s.replaceAll('&#44;',','):s).replaceAll('&#91;','[').replaceAll('&#93;',']').replaceAll('&amp;','&')
export function parseCQ(text) {
  if (typeof text !== 'string') throw new TypeError('需要 CQ 字符串')
  const parts=[]
  let start=0
  const plain=value=>{if(value) parts.push({type:'text',data:{text:unescapeCQ(value)}})}
  for(const m of text.matchAll(/\[CQ:([a-z_]+)((?:,[^\[\]]*)?)\]/g)) {
    if (!names.has(m[1])) continue
    const entries=m[2].split(',').slice(1).map(pair=>{
      const i=pair.indexOf('=')
      return i>0?[pair.slice(0,i),unescapeCQ(pair.slice(i+1),true)]:null
    })
    if (entries.some(e=>!e || !/^[a-z][a-zA-Z0-9_]*$/.test(e[0]) || ['constructor','prototype'].includes(e[0]))) continue
    plain(text.slice(start,m.index))
    parts.push({type:m[1],data:Object.fromEntries(entries)})
    start=m.index+m[0].length
  }
  plain(text.slice(start))
  return parts
}
