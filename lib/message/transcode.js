import { spawn } from 'node:child_process'
import { fault } from '../util.js'

// 只给 ffmpeg 传入受限的内存流。参数固定，不使用 shell 或外部 URL。
export async function transcode(encoded,type,maxBytes=5242880) {
  if(!encoded.startsWith('base64://')) return encoded
  const audio=type==='record'
  const args=['-nostdin','-loglevel','error','-protocol_whitelist','pipe','-threads','2','-i','pipe:0','-map_metadata','-1',
    ...(audio?['-vn','-ac','1','-ar','24000','-c:a','libmp3lame','-b:a','64k','-f','mp3']:
      ['-vf','scale=trunc(iw/2)*2:trunc(ih/2)*2','-pix_fmt','yuv420p','-c:v','libx264','-threads','2','-preset','veryfast',
        '-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4']),'pipe:1']
  return new Promise((resolve,reject)=>{
    const p=spawn('ffmpeg',args,{windowsHide:true,stdio:['pipe','pipe','ignore']})
    let total=0
    const chunks=[]
    function fail(code) {
      clearTimeout(timer)
      p.kill()
      reject(fault(code,'本地转码失败，请核对 ffmpeg、输入格式和大小限制'))
    }
    const timer=setTimeout(()=>fail('TRANSCODE_TIMEOUT'),30000)
    p.once('error',error=>fail(error.code==='ENOENT'?'FFMPEG_MISSING':'TRANSCODE_FAILED'))
    p.stdin.on('error',()=>{})
    p.stdout.on('data',chunk=>{
      total+=chunk.length
      if(total>maxBytes) return fail('MEDIA_TOO_LARGE')
      chunks.push(chunk)
    })
    p.once('close',code=>{
      clearTimeout(timer)
      if(code!==0 || !total) return fail('TRANSCODE_FAILED')
      resolve('base64://'+Buffer.concat(chunks).toString('base64'))
    })
    p.stdin.end(Buffer.from(encoded.slice(9),'base64'))
  })
}
