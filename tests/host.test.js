import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { MiaoBridge, loaderBarrier } from '../lib/host/miao.js'
import { EventQueue } from '../lib/events/queue.js'
import { LLBot } from '../lib/compat/bot.js'
import { normalizeMessage } from '../lib/events/normalize.js'
import { quiet, until } from './helpers.js'

test('loader readiness barrier returns immediately and resolves after all synchronous loading work', async () => {
  const sequence = []
  const loader = { createTask() { sequence.push('tasks') } }
  const original = loader.createTask
  const barrier = loaderBarrier(loader)
  let ready = false
  barrier.ready.then(() => { ready = true; sequence.push('ready') })
  assert.equal(ready, false)
  loader.createTask()
  sequence.push('sorted')
  assert.equal(loader.createTask, original)
  await barrier.ready
  assert.deepEqual(sequence, ['tasks', 'sorted', 'ready'])
})

test('global bridge preserves emitter identity and restores original descriptors', async () => {
  const root = new EventEmitter()
  root.uin = 88888
  root.isOnline = () => false
  const original = Object.getOwnPropertyDescriptor(root, 'uin')
  const originalOnline = root.isOnline
  const loader = { async deal() {} }
  const originalDeal = loader.deal
  const bot = new LLBot({ connected: true }, { logger: quiet })
  bot.uin = 123
  const bridge = new MiaoBridge(root, loader, { logger: quiet })
  bridge.attach(bot)
  assert.equal(root[123], bot)
  assert.equal(root.uin, 123)
  assert.equal(root.pickGroup(22), bot.pickGroup(22))
  assert.ok(root instanceof EventEmitter)
  assert.throws(() => { root.nickname = undefined }, TypeError)
  bridge.stop()
  assert.deepEqual(Object.getOwnPropertyDescriptor(root, 'uin'), original)
  assert.equal(root.isOnline, originalOnline)
  assert.equal(loader.deal, originalDeal)
  assert.equal(Object.hasOwn(root, 'nickname'), false)
})

test('icqq locked contacts use a derived Bot and share original listeners, even after stop', async () => {
  const root = new EventEmitter()
  const originalMap = new Map()
  Object.defineProperty(root, 'fl', { value: originalMap })
  Object.defineProperty(root, 'pickGroup', { value: () => 'icqq' })
  const globals = { Bot: root }
  const calls = []
  const loader = { deal(event) { calls.push(globals.Bot[event.self_id]) } }
  root.on('message', e => loader.deal(e))
  const bridge = new MiaoBridge(root, loader, { logger: quiet, globals })
  const bot = new LLBot({ connected: true })
  bot.uin = 123
  bridge.attach(bot)
  assert.equal(Object.getPrototypeOf(globals.Bot), root)
  assert.equal(globals.Bot.fl, bot.fl)
  assert.equal(globals.Bot.pickGroup(22), bot.pickGroup(22))
  assert.equal(root.fl, originalMap)
  assert.equal(root.pickGroup(22), 'icqq')
  globals.Bot.on('message.group', () => calls.push('group'))
  await bridge.dispatch({ post_type: 'message', message_type: 'group', self_id: 123 })
  assert.deepEqual(calls, ['group', bot])
  bridge.stop()
  assert.equal(globals.Bot, root)
  assert.equal(root[123], undefined)
  assert.equal(root.listenerCount('message.group'), 1)
})

test('a later change to the global Bot survives bridge cleanup', () => {
  const root = new EventEmitter()
  Object.defineProperty(root, 'fl', { value: new Map() })
  const globals = { Bot: root }
  const bridge = new MiaoBridge(root, { deal() {} }, { logger: quiet, globals })
  const bot = new LLBot({ connected: true })
  bot.uin = 123
  bridge.attach(bot)
  const replacement = {}
  globals.Bot = replacement
  bridge.stop()
  assert.equal(globals.Bot, replacement)
})

test('bridge emits each event name once and starts only one host task without waiting for it', async t => {
  const root = new EventEmitter()
  root.uin = 88888
  root.isOnline = () => false
  const original = Object.getOwnPropertyDescriptor(root, 'uin')
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  let started = 0, processed = 0
  const loader = { async deal() { started++; await pending; processed++ } }
  const originalDeal = loader.deal
  root.on('message', event => { loader.deal(event) })
  root.on('message.group', event => { loader.deal(event) })
  const observed = []
  for (const name of ['message', 'message.group', 'message.group.normal']) root.on(name, () => observed.push(name))
  const bot = new LLBot({ connected: true }, { logger: quiet }); bot.uin = 123
  const bridge = new MiaoBridge(root, loader, { logger: quiet })
  t.after(() => { finish(); bridge.stop() })
  bridge.attach(bot)
  assert.equal(root.pickGroup(22), bot.pickGroup(22))
  let dispatched = false
  const dispatch = bridge.dispatch({ post_type: 'message', message_type: 'group', sub_type: 'normal', self_id: 123 })
    .then(() => { dispatched = true })
  await until(() => dispatched)
  await dispatch
  assert.equal(started, 1)
  assert.equal(processed, 0)
  finish()
  await until(() => processed === 1)
  assert.equal(processed, 1)
  assert.deepEqual(observed.sort(), ['message', 'message.group', 'message.group.normal'].sort())
  bridge.stop()
  assert.deepEqual(Object.getOwnPropertyDescriptor(root, 'uin'), original)
  assert.equal(loader.deal, originalDeal)
  assert.equal(root[123], undefined)
  assert.equal(root.listenerCount('message'), 2)
})

test('bridge detects an online default Bot conflict and leaves original Bot untouched', () => {
  const root = new EventEmitter(); root.isOnline = () => true
  const loader = { deal() {} }
  const bot = new LLBot({ connected: true }); bot.uin = 123
  const bridge = new MiaoBridge(root, loader, { logger: quiet })
  assert.throws(() => bridge.attach(bot), { code: 'ADAPTER_CONFLICT' })
  assert.equal(root[123], undefined)
  bridge.stop()
})

test('the host handles context replies through its original awaitContext', async () => {
  let finish
  class Plugin {
    awaitContext() { return new Promise(resolve => { finish = resolve }) }
  }
  const original = Plugin.prototype.awaitContext
  const globals = { Bot: new EventEmitter(), plugin: Plugin }
  const seen = []
  const loader = { async deal(e) {
    const plugin = new Plugin()
    plugin.e = e
    if (e.first) seen.push(await plugin.awaitContext())
    else finish('reply')
  } }
  const bridge = new MiaoBridge(globals.Bot, loader, { globals, logger: quiet })
  const bot = new LLBot({ connected: true })
  bot.uin = 123
  bridge.attach(bot)
  globals.Bot.on('message', e => loader.deal(e))
  await bridge.dispatch({ post_type: 'message', first: true })
  assert.equal(seen.length, 0)
  await bridge.dispatch({ post_type: 'message' })
  await until(() => seen.length === 1)
  assert.deepEqual(seen, ['reply'])
  bridge.stop()
  assert.equal(Plugin.prototype.awaitContext, original)
})

test('incoming packets cannot inject Miao permission fields, aliases or context', async () => {
  const bot = new LLBot({ connected: true })
  bot.uin = 123
  const packet = { post_type: 'message', message_type: 'private', message: 'hi', self_id: 123, user_id: 55, message_id: 1, isMaster: true, atBot: true, hasAlias: true, isGroup: true, msg: '#test', group_id: 12 }
  const e = await normalizeMessage(packet, bot)
  assert.equal(e.raw_event, packet)
  assert.equal(e.isPrivate, true)
  assert.equal(e.isGroup, false)
  for (const key of ['isMaster', 'atBot', 'hasAlias', 'msg', 'group_id']) assert.equal(e[key], undefined)
})

test('event queue bounds work and preserves per-conversation order across async work', async () => {
  const events = [], releases = []
  const queue = new EventQueue({ maxQueue: 3, maxAgeMs: 1000, concurrency: 2 }, async item => {
    events.push(`start:${item}`)
    await new Promise(resolve => releases.push(resolve))
    events.push(`end:${item}`)
  }, quiet)
  queue.push('g1', 'a'); queue.push('g1', 'b'); queue.push('g2', 'c')
  assert.equal(queue.push('g3', 'overflow'), false)
  queue.resume()
  await until(() => releases.length === 2)
  assert.deepEqual(events, ['start:a', 'start:c'])
  releases.shift()()
  await until(() => events.includes('start:b'))
  assert.ok(events.indexOf('end:a') < events.indexOf('start:b'))
  releases.splice(0).forEach(release => release())
  await queue.idle()
})

test('normalization preserves reply IDs; failed role lookup cannot reuse stale owner permissions', async () => {
  const bot = new LLBot({ connected: true, call: async () => { throw new Error('unavailable') } }, { logger: quiet })
  bot.uin = 123
  bot.rememberMember(22, { user_id: 44, role: 'owner' })
  const event = await normalizeMessage({ self_id: 123, user_id: 44, group_id: 22, post_type: 'message', message_type: 'group', message_id: 'm1', sender: { nickname: 'member' }, message: [{ type: 'reply', data: { id: 'huge-id' } }, { type: 'text', data: { text: '#帮助' } }] }, bot)
  assert.equal(event.source.message_id, 'huge-id')
  assert.equal(event.msg, undefined)
  assert.equal(event.member.is_owner, false)
  assert.equal(event.member._info, undefined)
})

test('a reply cannot retrieve cached message content from another conversation', async () => {
  const bot = new LLBot({ connected: true })
  bot.uin = 123
  bot.rememberMessage({ user_id: 44, message_id: 5, message: 'private' })
  const event = await normalizeMessage({
    self_id: 123, user_id: 44, group_id: 22, post_type: 'message', message_type: 'group', message_id: 6,
    sender: { role: 'member' }, message: [{ type: 'reply', data: { id: '5' } }]
  }, bot)
  assert.deepEqual(event.source, { message_id: '5' })
})
