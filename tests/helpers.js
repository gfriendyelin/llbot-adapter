import { WebSocketServer } from 'ws'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
export const quiet = { info() {}, warn() {}, error() {}, debug() {} }
export const connection = { url: '', token: '', apiTimeoutMs: 100, heartbeatTimeoutMs: 2000, reconnect: { initialDelayMs: 20, maxDelayMs: 40 } }
export async function until(check, timeout = 2000) {
  const start = Date.now()
  while (!check()) { if (Date.now() - start > timeout) throw new Error('Condition timed out'); await delay(5) }
}
export async function server(t, handler) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(wss, 'listening')
  const packets = []
  wss.on('connection', (ws, request) => {
    ws.request = request
    ws.on('message', bytes => {
      const packet = JSON.parse(bytes.toString())
      packets.push(packet)
      const respond = (data, extra = {}) => ws.send(JSON.stringify({ status: 'ok', retcode: 0, data, echo: packet.echo, ...extra }))
      handler?.(packet, respond, ws)
    })
  })
  t.after(async () => { for (const ws of wss.clients) ws.terminate(); await new Promise(resolve => wss.close(resolve)) })
  return { wss, packets, url: `ws://127.0.0.1:${wss.address().port}` }
}
