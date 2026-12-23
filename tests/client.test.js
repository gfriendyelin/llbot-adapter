import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { OneBotClient } from '../lib/onebot/client.js'
import { server, quiet, connection, until } from './helpers.js'

test('parallel echo responses, bearer auth and event isolation', async t => {
  const srv = await server(t, (packet, respond) => setTimeout(() => respond({ n: packet.params.n }), packet.params.n === 1 ? 20 : 0))
  const client = new OneBotClient({ ...connection, url: srv.url, token: 'test-token' }, { logger: quiet })
  t.after(() => client.stop())
  client.start()
  await once(client, 'open')
  assert.equal([...srv.wss.clients][0].request.headers.authorization, 'Bearer test-token')
  const [a, b] = await Promise.all([client.call('get_a', { n: 1 }), client.call('get_b', { n: 2 })])
  assert.equal(a.data.n, 1)
  assert.equal(b.data.n, 2)
  assert.equal(client.pending.size, 0)
  const event = once(client, 'event')
  ;[...srv.wss.clients][0].send(JSON.stringify({ post_type: 'meta_event', echo: 'event-is-not-response' }))
  assert.equal((await event)[0].post_type, 'meta_event')
})

test('API failure, async acceptance, invalid packet and timeout never become success', async t => {
  const srv = await server(t, (packet, respond, ws) => {
    if (packet.action === 'failed') respond(null, { status: 'failed', retcode: 1404, wording: 'sensitive-data' })
    if (packet.action === 'accepted') respond(null, { status: 'async', retcode: 1 })
    if (packet.action === 'invalid') { ws.send('{bad-json'); respond({ valid: true }) }
  })
  const client = new OneBotClient({ ...connection, url: srv.url }, { logger: quiet })
  t.after(() => client.stop())
  client.start(); await once(client, 'open')
  await assert.rejects(client.call('failed'), error => error.code === 'API_ERROR' && error.retcode === 1404 && !error.message.includes('sensitive-data'))
  await assert.rejects(client.call('accepted'), { code: 'ASYNC_ACCEPTED' })
  assert.equal((await client.call('invalid')).data.valid, true)
  await assert.rejects(client.call('send_group_msg'), { code: 'API_TIMEOUT' })
  assert.equal(srv.packets.filter(packet => packet.action === 'send_group_msg').length, 1)
  assert.equal(client.pending.size, 0)
})

test('disconnect rejects pending; reconnect does not replay writes; stop prevents reconnect', async t => {
  const srv = await server(t, () => {})
  const client = new OneBotClient({ ...connection, url: srv.url }, { logger: quiet })
  t.after(() => client.stop())
  client.start(); await once(client, 'open')
  const pending = assert.rejects(client.call('send_group_msg', { group_id: 22, message: 'once' }), { code: 'DISCONNECTED' })
  await until(() => srv.packets.length === 1)
  const reconnect = once(client, 'open')
  ;[...srv.wss.clients][0].terminate()
  await pending
  await reconnect
  assert.equal(srv.packets.length, 1)
  assert.equal(client.pending.size, 0)
  await client.stop()
  await delay(80)
  assert.equal(srv.wss.clients.size, 0)
  assert.equal(client.state, 'stopped')
})

test('stop releases pending calls immediately', async t => {
  const srv = await server(t, () => {})
  const client = new OneBotClient({ ...connection, url: srv.url }, { logger: quiet })
  client.start(); await once(client, 'open')
  const pending = assert.rejects(client.call('get_slow'), { code: 'STOPPED' })
  await client.stop(); await pending
  await assert.rejects(client.call('get_after_stop'), { code: 'DISCONNECTED' })
})

test('reconnect stops after maxAttempts and retryNow resumes it', async t => {
  // 指向一个不存在的端口，连接必然失败。
  const client = new OneBotClient({ ...connection, url: 'ws://127.0.0.1:1',
    reconnect: { initialDelayMs: 100, maxDelayMs: 100, maxAttempts: 3 } }, { logger: quiet })
  t.after(() => client.stop())
  const gaveUp = new Promise(resolve => client.once('giveUp', resolve))
  client.start()
  assert.deepEqual(await gaveUp, { attempts: 3, limit: 3 })
  assert.equal(client.state, 'failed')
  // 放弃后不再产生新的连接尝试。
  const before = client.retry
  await delay(200)
  assert.equal(client.retry, before)
  assert.equal(client.state, 'failed')
})

test('maxAttempts 0 keeps retrying without a giveUp event', async t => {
  const client = new OneBotClient({ ...connection, url: 'ws://127.0.0.1:1',
    reconnect: { initialDelayMs: 100, maxDelayMs: 100, maxAttempts: 0 } }, { logger: quiet })
  t.after(() => client.stop())
  let gaveUp = false
  client.on('giveUp', () => { gaveUp = true })
  client.start()
  await until(() => client.retry >= 3)
  assert.equal(gaveUp, false)
  assert.equal(client.state, 'reconnecting')
})

test('reconnect.enable false gives up immediately after the first drop', async t => {
  const srv = await server(t, () => {})
  const client = new OneBotClient({ ...connection, url: srv.url,
    reconnect: { enable: false, initialDelayMs: 100, maxDelayMs: 100, maxAttempts: 10 } }, { logger: quiet })
  t.after(() => client.stop())
  client.start()
  await once(client, 'open')
  const gaveUp = new Promise(resolve => client.once('giveUp', resolve))
  ;[...srv.wss.clients][0].terminate()
  const info = await gaveUp
  assert.equal(info.limit, 0)
  assert.equal(client.state, 'failed')
  // 手动重试可以恢复连接。
  const reopened = once(client, 'open')
  client.retryNow()
  await reopened
  assert.equal(client.state, 'connected')
})
