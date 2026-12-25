import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { LLBotAdapter } from '../lib/adapter.js'
import { connection, quiet, server, until } from './helpers.js'

const groupMessage = {
  self_id: 123, user_id: 45, group_id: 678, post_type: 'message', message_type: 'group',
  message_id: -89, sender: { nickname: 'member', role: 'member' },
  message: [{ type: 'text', data: { text: '#ping' } }]
}

async function setup(t, { hostReady, expectedSelfId = 123, deal, online = true } = {}) {
  const logins = []
  const srv = await server(t, ({ action }, respond) => {
    if (action === 'get_login_info') { logins.push(user_id => respond({ user_id })); return }
    const actions = {
      get_version_info: { app_version: 'mock' }, get_friend_list: [], get_group_list: [{ group_id: 678 }],
      get_status: { online }, send_group_msg: { message_id: -9876 }, delete_msg: null
    }
    assert.ok(Object.hasOwn(actions, action), action)
    respond(actions[action])
  })
  const events = []
  const root = new EventEmitter()
  const loader = { async deal(e) {
    events.push(e)
    if (deal) return deal(e)
    const result = await e.reply('pong', true)
    await e.group.recallMsg(result.message_id)
  } }
  root.on('message', e => loader.deal(e))
  const config = {
    account: { expectedSelfId }, connection: { ...connection, url: srv.url, apiTimeoutMs: 1500 },
    compatibility: { defaultBot: true }, events: {}, cache: {}
  }
  const adapter = new LLBotAdapter({ root, loader, hostReady, config, logger: quiet })
  t.after(() => adapter.stop())
  adapter.start()
  await until(() => logins.length === 1)
  return { adapter, root, events, logins, packets: srv.packets, socket: () => [...srv.wss.clients][0] }
}

test('WS → host waits for loading, filters echoes and duplicates, quotes and recalls the real ID', async t => {
  let ready
  const hostReady = new Promise(resolve => { ready = resolve })
  const { adapter, socket, root, events, logins, packets } = await setup(t, { hostReady })
  const send = changes => socket().send(JSON.stringify({ ...groupMessage, ...changes }))
  send({}); send({}); send({ user_id: 123, message_id: 101 }); send({ post_type: 'message_sent', message_id: 102 })
  logins[0](123)
  await until(() => adapter.status().online)
  send({ self_id: 456, message_id: 103 })
  assert.equal(adapter.status().queued, 1)
  assert.equal(events.length, 0)
  ready(true)
  await until(() => packets.some(p => p.action === 'delete_msg') && adapter.status().pending === 0)
  await adapter.queue.idle()
  assert.equal(events.length, 1)
  assert.equal(events[0].bot, root[123])
  assert.deepEqual(packets.at(-2).params.message, [
    { type: 'reply', data: { id: '-89' } }, { type: 'text', data: { text: 'pong' } }
  ])
  assert.deepEqual(packets.at(-1).params, { message_id: -9876 })
  assert.equal(adapter.status().pending, 0)
})

test('a second command in the same group can reply while the first plugin task is still running', async t => {
  let finishFirst
  const firstPending = new Promise(resolve => { finishFirst = resolve })
  t.after(finishFirst)
  const finished = []
  const { adapter, socket, events, logins, packets } = await setup(t, {
    async deal(e) {
      if (e.message_id === -89) await firstPending
      await e.reply(String(e.message_id))
      finished.push(e.message_id)
    }
  })
  logins[0](123)
  await until(() => adapter.state === 'ready')
  socket().send(JSON.stringify(groupMessage))
  await until(() => events.length === 1)
  socket().send(JSON.stringify({ ...groupMessage, message_id: -90 }))
  await until(() => finished.length === 1)
  assert.deepEqual(events.map(e => e.message_id), [-89, -90])
  assert.deepEqual(finished, [-90])
  assert.equal(adapter.status().queued, 0)
  finishFirst()
  await until(() => finished.length === 2)
  assert.deepEqual(finished, [-90, -89])
  assert.deepEqual(packets.filter(p => p.action === 'send_group_msg').map(p => p.params.group_id), [678, 678])
})

test('online, heartbeat offline, kickoff and recovery each emit the matching system event once', async t => {
  const { adapter, socket, logins } = await setup(t)
  const seen = []
  for (const name of ['system', 'system.online', 'system.offline', 'system.offline.heartbeat', 'system.offline.kickoff'])
    adapter.bridge.root.on(name, e => seen.push([name, e.notice_type, e.sub_type, e.self_id]))
  logins[0](123)
  await until(() => adapter.state === 'ready')
  assert.deepEqual(seen, [['system.online', 'online', undefined, 123], ['system', 'online', undefined, 123]])

  const heartbeat = online => socket().send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 123, status: { online } }))
  seen.length = 0
  heartbeat(false)
  await until(() => seen.length > 0)
  assert.deepEqual(seen.filter(([n]) => n !== 'system'), [
    ['system.offline.heartbeat', 'offline', 'heartbeat', 123], ['system.offline', 'offline', 'heartbeat', 123]])
  // 重复的离线心跳不重复推送。
  seen.length = 0
  heartbeat(false)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(seen, [])

  seen.length = 0
  heartbeat(true)
  await until(() => seen.length > 0)
  assert.deepEqual(seen.filter(([n]) => n !== 'system'), [['system.online', 'online', undefined, 123]])

  // LLBot 主动推送的掉线通知走独立分支，不再重复触发心跳事件。
  seen.length = 0
  socket().send(JSON.stringify({ post_type: 'notice', notice_type: 'bot_offline', self_id: 123, message: 'kicked' }))
  await until(() => seen.length > 0)
  assert.deepEqual(seen.filter(([n]) => n !== 'system'), [
    ['system.offline.kickoff', 'offline', 'kickoff', 123], ['system.offline', 'offline', 'kickoff', 123]])
  assert.equal(adapter.status().online, false)

  // 其他账号的掉线通知必须忽略。
  seen.length = 0
  socket().send(JSON.stringify({ post_type: 'notice', notice_type: 'bot_offline', self_id: 456 }))
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(seen, [])
})

test('wrong configured account stops before registration or contact lookup', async t => {  const { adapter, root, logins, packets } = await setup(t)
  logins[0](999)
  await until(() => adapter.state === 'stopped' && !adapter.client.connected)
  assert.equal(root[999], undefined)
  assert.deepEqual(packets.map(p => p.action), ['get_login_info'])
})

test('reconnect blocks both scheduled sends and raw calls until the account matches', async t => {
  const { adapter, root, socket, logins, packets } = await setup(t, { expectedSelfId: null })
  logins[0](123)
  await until(() => adapter.state === 'ready')
  const group = root.pickGroup(678)
  socket().terminate()
  await until(() => logins.length === 2)
  assert.equal(root.isOnline(), false)
  await assert.rejects(group.sendMsg('pending'), { code: 'ACCOUNT_NOT_READY' })
  await assert.rejects(root[123].llbot.call('delete_msg', { message_id: 1 }), { code: 'ACCOUNT_NOT_READY' })
  logins[1](456)
  await until(() => adapter.state === 'stopped' && !root[123])
  assert.equal(root[456], undefined)
  assert.equal(packets.filter(p => ['send_group_msg', 'delete_msg'].includes(p.action)).length, 0)
})

test('single-account offline status blocks business calls without blocking diagnostics', async t => {
  const { adapter, root, logins, packets } = await setup(t, { online: false })
  logins[0](123)
  await until(() => adapter.state === 'ready')
  assert.equal(adapter.status().online, false)
  await assert.rejects(root.sendGroupMsg(678, 'offline'), { code: 'ACCOUNT_OFFLINE' })
  await root[123].llbot.call('get_status')
  assert.equal(packets.filter(p => p.action === 'send_group_msg').length, 0)
})

test('same account reconnect keeps contacts, rejects stale media and accepts new sends', async t => {
  const { adapter, root, socket, logins, packets } = await setup(t)
  logins[0](123)
  await until(() => adapter.state === 'ready')
  const group = root.pickGroup(678)
  let release
  const result = group.sendMsg(new Promise(resolve => { release = resolve }))
  socket().terminate()
  await until(() => logins.length === 2)
  logins[1](123)
  await until(() => adapter.state === 'ready')
  assert.equal(root.pickGroup(678), group)
  release('stale')
  await assert.rejects(result, { code: 'DISCONNECTED' })
  await group.sendMsg('fresh')
  assert.deepEqual(packets.filter(p => p.action === 'send_group_msg').map(p => p.params.message[0].data.text), ['fresh'])
})
