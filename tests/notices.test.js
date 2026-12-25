import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stringify } from 'yaml'
import { loadConfig, merge, validateConfig } from '../lib/config.js'
import { createPanel } from '../lib/guoba.js'
import { Runtime } from '../lib/runtime.js'
import { quiet, server, until } from './helpers.js'

const folder = new URL('../config/', import.meta.url)
const source = new URL('default.yaml', folder)
const { config: defaults } = await loadConfig(folder, {}, { file: source, create: false })

async function fixture(t, list, notices) {
  const root = new EventEmitter(), errors = [], seen = [], names = []
  const srv = await server(t, ({ action }, reply) => reply(({
    get_login_info: { user_id: 123 }, get_status: { online: true }, get_version_info: {},
    get_group_list: [{ group_id: 22 }], get_friend_list: [], send_group_msg: { message_id: 1 }
  })[action]))
  const loader = {
    checkGuildMsg(e) { return e.detail_type === 'guild' },
    async deal(e) {
      if (this.checkGuildMsg(e)) return
      await Promise.resolve()
      seen.push([this, e.bot, root.uin, e.sub_type, e.user_id])
      if (e.sub_type === 'increase') await e.reply([{ type: 'at', qq: e.user_id }, '欢迎新人！'])
      if (e.sub_type === 'decrease') await e.reply(`${e.member.nickname}退群了`)
    }
  }
  for (const name of ['notice.group.increase', 'notice.group.decrease']) root.on(name, () => names.push(name))
  for (const name of ['notice', 'notice.group', 'request']) root.on(name, e => loader.deal(e))
  const settings = list ? { defaultAccount: 123, accounts: [{ selfId: 123, mode: 'forward-ws', url: srv.url }] }
    : { account: { expectedSelfId: 123 }, connection: { url: srv.url } }
  const raw = { enabled: true, ...settings, events: { ...(notices == null ? {} : { notices }), maxQueue: 37 } }
  const runtime = new Runtime({ root, loader, logger: { ...quiet, error: msg => errors.push(msg) } })
  t.after(() => runtime.stop())
  runtime.start(validateConfig(merge(defaults, raw), {}))
  const [a] = runtime.sessions()
  await until(() => a.state === 'ready')
  const [ws] = srv.wss.clients
  async function send(packet) {
    const arrived = once(a.client, 'event')
    ws.send(JSON.stringify({ post_type: 'notice', self_id: 123, group_id: 22, user_id: 44, ...packet }))
    await arrived
    await a.queue.idle()
    await Promise.all([...a.bridge.hostTasks])
  }
  return { send, seen, names, errors, loader, a, runtime, raw, packets: srv.packets }
}

const joinEvent = { notice_type: 'group_increase', sub_type: 'approve', nickname: '小北' }
const leaveEvent = { notice_type: 'group_decrease', sub_type: 'leave' }
const request = { post_type: 'request', request_type: 'group', sub_type: 'add', flag: 'example' }

for (const list of [false, true]) {
  const mode = list ? 'accounts' : 'legacy'
  test(`${mode}: default join and leave notices reach the loader once and reply to the group`, async t => {
    const { send, seen, names, errors, loader, a, packets } = await fixture(t, list)
    await send(request)
    await send(joinEvent)
    await send(leaveEvent)
    assert.deepEqual(errors, [])
    assert.deepEqual(names, ['notice.group.increase', 'notice.group.decrease'])
    assert.deepEqual(seen.map(row => row.slice(2)), [[123, 'increase', 44], [123, 'decrease', 44]])
    for (const [receiver, bot] of seen) {
      assert.equal(list ? Object.getPrototypeOf(receiver) : receiver, loader)
      assert.equal(bot, a.bot)
    }
    assert.deepEqual(packets.filter(p => p.action === 'send_group_msg').map(p => p.params), [
      { group_id: 22, message: [{ type: 'at', data: { qq: '44' } }, { type: 'text', data: { text: '欢迎新人！' } }] },
      { group_id: 22, message: [{ type: 'text', data: { text: '小北退群了' } }] }
    ])
  })

  test(`${mode}: event switches apply after persistence without replacing the connection`, async t => {
    const { send, seen, names, runtime, a } = await fixture(t, list, false)
    const original = runtime.config
    const next = merge(original, { events: { notices: true } })
    await send(joinEvent)
    await send(leaveEvent)
    assert.deepEqual(names, [])
    await assert.rejects(runtime.apply(next, async () => { throw Error('disk full') }), /disk full/)
    assert.equal(a.bot.llbot.capabilities.notices, false)
    await runtime.apply(next)
    assert.ok(runtime.sessions()[0] === a, 'event switches must reuse the active adapter')
    assert.equal(a.bot.llbot.capabilities.notices, true)
    await send({ ...joinEvent, sub_type: 'invite' })
    await runtime.apply(merge(original, { events: { requests: true } }))
    assert.equal(a.bot.llbot.capabilities.requests, true)
    await send(leaveEvent)
    await send(request)
    assert.deepEqual(seen.map(row => row[3]), ['increase', 'add'])
    assert.deepEqual(names, ['notice.group.increase'])
  })
}

test('Guoba exposes separate switches and preserves an explicit opt-out and legacy connection', async t => {
  const { runtime, raw, a } = await fixture(t, false, false)
  const dir = await mkdtemp(join(tmpdir(), 'llbot-notices-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const url = pathToFileURL(dir + sep)
  await copyFile(source, new URL('default.yaml', url))
  await writeFile(new URL('config.yaml', url), stringify(raw))
  const panel = createPanel(url, {}, () => runtime).configInfo
  for (const key of ['notices', 'requests']) assert.equal(panel.schemas.find(s => s.field === key)?.component, 'Switch')
  const Result = { ok: () => true, error: msg => msg }
  const form = await panel.getConfigData()
  assert.equal(form.notices, false)
  assert.equal(form.requests, false)
  assert.equal(await panel.setConfigData({ ...form, notices: true }, { Result }), true)
  const { config } = await loadConfig(url, {})
  assert.deepEqual(config.accounts, [])
  assert.ok(runtime.sessions()[0] === a, 'saving the form must preserve the active adapter')
  assert.equal(config.events.maxQueue, 37)
  assert.equal(config.events.notices, true)
  assert.equal(config.events.requests, false)
  assert.equal(await panel.setConfigData({ requests: true }, { Result }), true)
  assert.equal((await panel.getConfigData()).requests, true)
  assert.equal(a.bot.llbot.capabilities.requests, true)
})

test('host errors identify the event without logging plugin messages or packet details', async t => {
  const { send, errors, loader } = await fixture(t, false, true)
  loader.checkGuildMsg = () => { throw new TypeError('private text') }
  await send(joinEvent)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /notice\.group\.increase/)
  assert.match(errors[0], /TypeError/)
  assert.doesNotMatch(errors[0], /private text|小北/)
})
