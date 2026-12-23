import { parseArgs } from 'node:util'
import { loadConfig, accountConfig } from '../lib/config.js'
import { diagnose, formatReport, result } from '../lib/diagnostic.js'

const help = `用法  node scripts/doctor.js [--config 文件路径] [--account 机器人QQ] [--connect] [--json]

默认只校验配置，不创建文件、不打开连接。--connect 显式启用一次只读联调。
联调可在 enabled 为 false 时运行。正向连接使用配置地址，反向模式独占监听端口并等待 10 秒。
请用配置中指定的环境变量传入令牌，切勿在命令行输入令牌。
退出码  0 正常，1 失败，2 部分可选能力未确认。`

async function main(){
  let args
  try {
    args=parseArgs({options:{config:{type:'string'},account:{type:'string'},connect:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean'}}}).values
    if(args.config==='') throw new Error()
  } catch {
    return result('BAD_ARGS')
  }
  if(args.help) { console.log(help);return }
  try {
    const {config}=await loadConfig(new URL('../config/',import.meta.url),process.env,{create:false,file:args.config})
    return await diagnose(accountConfig(config,args.account),{connect:args.connect,onListening:()=>{
      if(!args.json) console.error('已开始监听反向 WS，等待 LLBot 连接…')
    }})
  } catch(err) { return result(err.code==='ENOENT'?'CONFIG_MISSING':'INVALID_CONFIG') }
}
const report=await main()
if(report){
  console.log(process.argv.slice(2).includes('--json') ? JSON.stringify(report,null,2) : formatReport(report))
  process.exitCode=({ok:0,error:1,warn:2})[report.level]
}
