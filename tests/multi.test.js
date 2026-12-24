import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse, stringify } from 'yaml'
import { accountConfig, loadConfig, merge, validateConfig } from '../lib/config.js'
import { createPanel } from '../lib/guoba.js'
import { AccountManager } from '../lib/manager.js'
import { quiet, server, until } from './helpers.js'

const source = new URL('../config/default.yaml', import.meta.url)
const defaults = parse(await readFile(source, 'utf8'))
const forward = (selfId, url = 'ws://127.0.0.1:' + selfId) => ({ selfId, mode: 'forward-ws', url })
const reverse = (selfId, port) => ({ selfId, mode: 'reverse-ws', port, tokenEnv: 'LLBOT_SECOND' })
// 面板行由所属列表决定方向，不接受 mode 字段。
const row = ({ mode, ...rest }) => rest
const config = (accounts, defaultAccount = 7777, env = {}) =>
  validateConfig(merge(defaults, { enabled: true, defaultAccount, accounts }), env)
const Result = { ok: () => ({ ok: true }), error: error => ({ ok: false, error }) }

async function fixture(t, raw, env = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'llbot-multi-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folder = pathToFileURL(dir + sep)
  const file = new URL('config.yaml', folder)
  await copyFile(source, new URL('default.yaml', folder))
  await writeFile(file, '# retained\n' + stringify(raw))
  const panel = createPanel(folder, env).configInfo
  return {
    folder, read: () => readFile(file, 'utf8'), view: () => panel.getConfigData(),
    save: fields => panel.setConfigData(fields, { Result }),
    load: async () => (await loadConfig(folder, env, { create: false })).config
  }
}

test('single-account YAML shows up as one forward row and upgrades to the list', async t => {
  const f = await fixture(t, { enabled: true, account: { expectedSelfId: 7777 },
    connection: { token: 'old-secret', tokenEnv: '' }, extra: { keep: true } })
  assert.equal(accountConfig(await f.load(), 7777).connection.token, 'old-secret')
  const form = await f.view()
  // 顶层单账号连接被合成成一行，面板才看得到现有配置。
  assert.equal(form.forwardBots.length, 1)
  assert.deepEqual(form.reverseBots, [])
  assert.equal(form.forwardBots[0].selfId, 7777)
  assert.equal(form.forwardBots[0].token, 'old-secret')
  assert.equal(form.forwardBots[0].url, defaults.connection.url)
  assert.deepEqual(await f.save({ ...form, notices: true }), { ok: true })
  assert.equal((await f.load()).events.notices, true)

  // 提交连接列表后写入 accounts，顶层 connection 保持原样不被清空。
  assert.deepEqual(await f.save({ forwardBots: [row(forward(7777)), row(forward(8888))], reverseBots: [], defaultAccount: 8888 }), { ok: true })
  const migrated = await f.load()
  assert.equal(accountConfig(migrated).account.expectedSelfId, 8888)
  assert.equal(accountConfig(migrated, 7777).connection.token, '')
  assert.equal(parse(await f.read()).connection.token, 'old-secret')
  assert.ok(parse(await f.read()).extra.keep)
  assert.match(await f.read(), /^# retained/)
})

test('single-account reverse connection surfaces as a reverse row', async t => {
  const f = await fixture(t, { enabled: true, account: { expectedSelfId: 7777 },
    connection: { mode: 'reverse-ws', token: 'old-secret', reverse: { host: '127.0.0.1', port: 3002, path: '/onebot/v11/ws' } } })
  const form = await f.view()
  assert.deepEqual(form.forwardBots, [])
  assert.equal(form.reverseBots.length, 1)
  assert.equal(form.reverseBots[0].port, 3002)
  assert.equal(form.reverseBots[0].token, 'old-secret')
})

test('forward and reverse rows select their own credentials, including a disabled row', () => {
  const env = { LLBOT_ACCESS_TOKEN: 'ignored', LLBOT_SECOND: 'from-env' }
  const c = config([forward(7777), reverse(8888, 3002),
    { ...reverse(9999, 3002), enabled: false, tokenEnv: 'LLBOT_LATER' }], '8888', env)
  assert.equal(accountConfig(c).connection.token, 'from-env')
  assert.equal(accountConfig(c, '7777').connection.token, '')
  assert.equal(c.accounts[2].connection.token, '')
  for (const id of [9999, 1234]) assert.throws(() => accountConfig(c, id), { code: 'INVALID_CONFIG' })
})

test('account list rejects duplicate IDs, normalized endpoints, listener overlaps and unavailable defaults', () => {
  const a = forward(7777)
  const b = forward(8888)
  const r = reverse(7777, 3999)
  const invalid = [
    [[a, { ...b, selfId: '7777' }]], [[a, { ...b, url: a.url + '/' }]],
    [[r, { ...reverse(8888, 3999), host: '0.0.0.0', path: '/another' }]],
    [[a, b], null], [[a, b], 9999], [[a, { ...b, enabled: false }], 8888],
    [[a, { ...b, tokenEnv: 'bad var' }]], [[a, { ...b, enabled: 'false' }]]
  ]
  for (const [rows, id] of invalid)
    assert.throws(() => config(rows, id, { LLBOT_SECOND: 'test' }), { code: 'INVALID_CONFIG' })
  assert.throws(() => config([a, reverse(8888, 3002)]), { code: 'INVALID_CONFIG' })
})

test('forward and reverse rows stay in separate lists and keep their own tokens', async t => {
  const f = await fixture(t, { defaultAccount: 7777, accounts: [
    { ...forward(7777), token: 'saved-a', localOnly: 42 },
    { ...reverse(8888, 3002), token: 'saved-b' }
  ] }, { LLBOT_SECOND: 'resolved-secret' })
  const form = await f.view()
  // 正向行只带地址，反向行只带监听参数，互不出现对方字段。
  assert.deepEqual(form.forwardBots.map(a => a.token), ['saved-a'])
  assert.deepEqual(form.reverseBots.map(a => a.token), ['saved-b'])
  assert.ok(!('host' in form.forwardBots[0]) && !('port' in form.forwardBots[0]))
  assert.ok(!('url' in form.reverseBots[0]))
  // 面板回显 YAML 明文令牌，但不暴露环境变量解析出的值和未知字段。
  assert.doesNotMatch(JSON.stringify(form), /resolved-secret|localOnly/)

  form.forwardBots[0].name = '新的默认'
  assert.deepEqual(await f.save({ ...form, defaultAccount: 8888 }), { ok: true })
  const yaml = await f.read()
  assert.doesNotMatch(yaml, /resolved-secret/)
  assert.deepEqual(parse(yaml).accounts.map(a => a.token), ['saved-a', 'saved-b'])
  assert.deepEqual(parse(yaml).accounts.map(a => a.mode), ['forward-ws', 'reverse-ws'])
  assert.equal(accountConfig(await f.load()).connection.token, 'resolved-secret')
  assert.equal((await f.view()).forwardBots[0].name, '新的默认')
})

test('Guoba refuses invalid changes without touching the previous file or leaving temp files', async t => {
  const f = await fixture(t, { defaultAccount: 7777, accounts: [{ ...forward(7777), token: 'saved-a' }] })
  const before = await f.read()
  const [a] = (await f.view()).forwardBots
  const [r] = (await f.view()).reverseBots
  const invalid = [{ defaultAccount: 8888 }, { forwardBots: [], reverseBots: [] },
    { connection: { token: 'unsafe' } }, { unexpectedField: 1 }, { single_token: 'unsafe' },
    { forwardBots: [{ ...a, token: 123 }] }, { forwardBots: [{ ...a, token: 'line\nbreak' }] },
    { forwardBots: [{ ...a, tokenEnv: 'PATH' }] }, { forwardBots: [{ ...a, url: a.url + '/?access_token=unsafe' }] },
    { forwardBots: [{ ...a, port: 3002 }] }, { reverseBots: [{ selfId: 8888, url: 'ws://127.0.0.1:3002' }] },
    { forwardBots: [{ ...a, url: '' }] }]
  for (const patch of invalid) {
    const result = await f.save(patch)
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.error, /saved-a|unsafe/)
    assert.equal(await f.read(), before)
  }
  assert.deepEqual((await readdir(f.folder)).sort(), ['config.yaml', 'default.yaml'])
})

test('Guoba edits tokens in place and adds accounts to either list', async t => {
  const f = await fixture(t, { defaultAccount: 7777, accounts: [{ ...forward(7777), token: 'saved-a' }] })
  const [a] = (await f.view()).forwardBots
  assert.equal(a.token, 'saved-a')

  // 令牌随地址一起修改。
  assert.deepEqual(await f.save({ forwardBots: [{ ...a, url: 'ws://127.0.0.1:9001', token: 'fresh-token' }] }), { ok: true })
  assert.equal(parse(await f.read()).accounts[0].token, 'fresh-token')

  // 清空输入即删除令牌。
  const cleared = { ...a, token: '' }
  assert.deepEqual(await f.save({ forwardBots: [cleared] }), { ok: true })
  assert.equal(parse(await f.read()).accounts[0].token, '')

  // 正向和反向可以同时存在，各自保存自己的令牌和参数。
  assert.deepEqual(await f.save({
    forwardBots: [cleared],
    reverseBots: [{ selfId: 8888, host: '127.0.0.1', port: 3002, token: 'second' }],
    defaultAccount: 7777
  }), { ok: true })
  const saved = parse(await f.read()).accounts
  assert.deepEqual(saved.map(x => [x.selfId, x.mode, x.token]), [[7777, 'forward-ws', ''], [8888, 'reverse-ws', 'second']])
  assert.equal(accountConfig(await f.load(), 8888).connection.token, 'second')
})

test('concurrent partial Guoba writes preserve both updates', async t => {
  const f = await fixture(t, { defaultAccount: 7777, accounts: [forward(7777), forward(8888)] })
  const results = await Promise.all([f.save({ defaultAccount: 8888 }), f.save({ requests: true })])
  assert.ok(results.every(r => r.ok))
  const after = await f.load()
  assert.equal(after.defaultAccount, 8888)
  assert.equal(after.events.requests, true)
})

test('saving only visible Guoba fields keeps group filters and selects the first enabled account when default is blank', async t => {
  const f = await fixture(t, { defaultAccount: 7777, accounts: [
    { ...forward(7777), bindGroups: [3456], allowGroups: [3456, 6789], blockUsers: [4567] },
    { ...forward(8888), blockGroups: [5678] }
  ] })
  assert.deepEqual(await f.save({
    defaultAccount: null,
    forwardBots: [row(forward(8888)), { ...row(forward(7777)), url: 'ws://127.0.0.1:9001' }]
  }), { ok: true })
  const after = await f.load()
  assert.equal(after.defaultAccount, 8888)
  assert.deepEqual(after.accounts[0].blockGroups, [5678])
  assert.deepEqual(after.accounts[1].bindGroups, [3456])
  assert.deepEqual(after.accounts[1].allowGroups, [3456, 6789])
  assert.deepEqual(after.accounts[1].blockUsers, [4567])
})

async function peers(t, login = 7777) {
  const make = id => server(t, ({ action }, respond) => respond(({
    get_login_info: { user_id: id }, get_status: { online: true }, get_version_info: {},
    get_friend_list: [], get_group_list: [{ group_id: 678 }], send_group_msg: { message_id: id }
  })[action]))
  const a = await make(login), b = await make(8888)
  const rows = [forward(7777, a.url), forward(8888, b.url)]
  const root = new EventEmitter(), events = []
  const deal = async e => { await Promise.resolve(); events.push([root.uin, e]) }
  const loader = { deal }
  root.on('message', e => loader.deal(e))
  const manager = new AccountManager({ root, loader, config: config(rows), globals: { Bot: root }, logger: quiet })
  t.after(() => manager.stop())
  manager.start()
  await until(() => manager.get(8888).state === 'ready')
  const sent = p => p.packets.filter(x => x.action === 'send_group_msg').length
  return { manager, rows, a, b, sent, root, loader, deal, events }
}

test('multi-account sends wait for readiness and reject offline status even during initial login', async t => {
  let status
  const first = await server(t, ({ action }, respond) => {
    if (action === 'get_status') { status = respond; return }
    respond(({ get_login_info: { user_id: 7777 }, get_version_info: {}, get_friend_list: [],
      get_group_list: [], send_group_msg: { message_id: 123 } })[action])
  })
  const root = new EventEmitter()
  const manager = new AccountManager({ root, loader: { deal() {} }, globals: { Bot: root },
    config: config([forward(7777, first.url)]), logger: quiet })
  t.after(() => manager.stop())
  manager.start()
  await until(() => status)
  await assert.rejects(root.sendGroupMsg(678, 'initializing'), { code: 'ACCOUNT_NOT_READY' })
  status({ online: false })
  await until(() => manager.get().state === 'ready')
  await assert.rejects(root.sendGroupMsg(678, 'offline'), { code: 'ACCOUNT_OFFLINE' })
  assert.ok(!first.packets.some(p => p.action === 'send_group_msg'))
})

test('wrong primary login cannot route through a ready secondary or register the wrong Bot', async t => {
  const { manager, root, a, b, sent } = await peers(t, 9999)
  await until(() => manager.get().disposed)
  assert.equal(root.uin, 7777)
  assert.equal(root[7777], undefined)
  assert.equal(root[9999], undefined)
  assert.deepEqual(a.packets.map(p => p.action), ['get_login_info'])
  await assert.rejects(root.sendGroupMsg(678, 'blocked'), { code: 'ACCOUNT_NOT_READY' })
  assert.equal(sent(b), 0)
  await root[8888].sendGroupMsg(678, 'explicit')
  assert.equal(sent(b), 1)
})

test('delayed reply and picked group retain sender across a default switch, managed peers do not loop', async t => {
  const { manager, rows, a, b, sent, root, events, loader, deal } = await peers(t)
  await until(() => manager.get().state === 'ready')
  const picked = root.pickGroup(678)
  const send = (user_id, message_id) => [...b.wss.clients][0].send(JSON.stringify({
    self_id: 8888, group_id: 678, post_type: 'message', message_type: 'group', message_id, user_id,
    sender: { nickname: 'test', role: 'member' }, message: [{ type: 'text', data: { text: '#ping' } }]
  }))
  send(7777, 1)
  send(1234, 2)
  await until(() => events.some(([, e]) => e.user_id === 1234))
  assert.deepEqual(events.map(([id]) => id), [8888])
  assert.equal(root.uin, 7777)
  await events[0][1].reply('reply')
  assert.equal(sent(b), 1)
  const previous = manager.get(8888)
  await manager.apply(config(rows, 8888))
  assert.equal(manager.get(), previous)
  await picked.sendMsg('previous')
  await root.sendGroupMsg(678, 'new default')
  assert.deepEqual([sent(a), sent(b)], [1, 2])
  await manager.apply(config([rows[0]]))
  assert.equal(root[8888], undefined)
  await assert.rejects(events[0][1].reply('expired'), { code: 'ACCOUNT_NOT_READY' })
  assert.equal(sent(a), 1)
  await manager.stop()
  assert.equal(root.uin, undefined)
  assert.equal(root[7777], undefined)
  assert.equal(loader.deal, deal)
})
