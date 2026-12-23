import test from 'node:test'
import assert from 'node:assert/strict'
import { LLBot } from '../lib/compat/bot.js'
import { quiet } from './helpers.js'

function fake(override = () => undefined) {
  const calls = []
  const client = { connected: true, async call(action, params) {
    calls.push({ action, params })
    const replacement = await override(action, params)
    if (replacement !== undefined) return { data: replacement }
    return { data: ({ get_friend_list: [{ user_id: 44, nickname: 'friend' }], get_group_list: [{ group_id: 22, group_name: 'group' }], get_group_member_info: { user_id: 44, role: 'owner' }, get_group_member_list: [{ user_id: 44, role: 'admin' }], send_group_msg: { message_id: -123 }, send_private_msg: { message_id: 'opaque-id' }, send_group_forward_msg: { message_id: 456 } })[action] }
  } }
  return { bot: new LLBot(client, { logger: quiet }), calls }
}

test('stable sync contacts and caches; owner counts as admin; unknown role is never privileged', async () => {
  const { bot } = fake()
  await bot.initialize({ user_id: 123, nickname: 'LLBot' })
  assert.equal(bot.fl.get(44).nickname, 'friend')
  assert.equal(bot.pickGroup(22).name, 'group')
  assert.equal(bot.pickGroup('22'), bot.pickGroup(22))
  const member = bot.pickMember(22, 44)
  assert.equal(member._info, undefined)
  assert.equal(member.is_admin, false)
  bot.rememberMember(22, { user_id: 44, role: 'owner' })
  assert.equal(member.is_admin, true)
  assert.equal(member.is_owner, true)
  assert.equal(member._info.role, 'owner')
  bot.setOnline(true)
  assert.equal(bot.isOnline(), true)
  bot.client.connected = false
  assert.equal(bot.isOnline(), false)
})

test('member queries share one in-flight request and return Map for list', async () => {
  const { bot, calls } = fake()
  await bot.initialize({ user_id: 123 })
  const [a, b] = await Promise.all([bot.getGroupMemberInfo(22, 44), bot.getGroupMemberInfo(22, 44)])
  assert.equal(a, b)
  assert.equal(calls.filter(call => call.action === 'get_group_member_info').length, 1)
  assert.ok((await bot.getGroupMemberList(22)) instanceof Map)
  assert.equal(bot.pickMember(22, 44).is_owner, false)
})

test('send returns real IDs and adds quote; no fabricated seq/rand; forward uses dedicated action', async () => {
  const { bot, calls } = fake()
  await bot.initialize({ user_id: 123, nickname: 'LLBot' })
  const response = await bot.pickGroup(22).sendMsg('hello', { message_id: '99999999999999999999' })
  assert.equal(response.message_id, -123)
  assert.equal(response.seq, undefined)
  assert.deepEqual(calls.at(-1).params.message[0], { type: 'reply', data: { id: '99999999999999999999' } })
  const forward = bot.pickGroup(22).makeForwardMsg([{ message: 'forward' }])
  assert.equal((await bot.pickGroup(22).sendMsg(forward)).message_id, 456)
  assert.equal(calls.at(-1).action, 'send_group_forward_msg')
  assert.equal(calls.at(-1).params.messages[0].data.uin, '123')
  assert.equal((await bot.pickFriend(44).sendMsg('hi')).message_id, 'opaque-id')
})

test('one failed contact list does not prevent initialization; missing send ID fails', async () => {
  const { bot } = fake(action => { if (action === 'get_friend_list') throw new Error('unavailable'); if (action === 'send_group_msg') return {} })
  await bot.initialize({ user_id: 123 })
  assert.equal(bot.gl.size, 1)
  await assert.rejects(bot.sendGroupMsg(22, 'hello'), { code: 'MISSING_MESSAGE_ID' })
  await assert.rejects(bot.sendGroupMsg(22, []), { code: 'EMPTY_MESSAGE' })
})
