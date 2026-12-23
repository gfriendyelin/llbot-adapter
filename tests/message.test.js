import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { decodeMessage, encodeMessage, makeForward, isForward, encodeForward } from '../lib/message/index.js'

test('OneBot segments decode into Miao flat segments and preserve opaque reply ID', () => {
  const result = decodeMessage([
    { type: 'reply', data: { id: '900719925474099300' } },
    { type: 'text', data: { text: '#帮助' } },
    { type: 'at', data: { qq: '123456' } },
    { type: 'image', data: { file: 'opaque', url: 'https://example.org/a.png' } },
    { type: 'json', data: { data: '{"test":1}' } }
  ])
  assert.equal(result.replyId, '900719925474099300')
  assert.equal(result.message[0].text, '#帮助')
  assert.equal(result.message[1].qq, 123456)
  assert.equal(result.message[2].url, 'https://example.org/a.png')
  assert.equal(result.message[3].data, '{"test":1}')
})

test('plain CQ-looking strings remain text; arrays and Promise content retain order', async () => {
  const result = await encodeMessage(['[CQ:at,qq=all]', Promise.resolve({ type: 'at', qq: 'all' }), { type: 'text', data: { text: '<literal>&' } }])
  assert.deepEqual(result, [
    { type: 'text', data: { text: '[CQ:at,qq=all]' } },
    { type: 'at', data: { qq: 'all' } },
    { type: 'text', data: { text: '<literal>&' } }
  ])
})

test('icqq Buffer image and remote media encode, oversized inline media rejects', async () => {
  const buffer = Buffer.from('small-image')
  const result = await encodeMessage([{ type: 'image', file: buffer }, { type: 'image', file: 'https://example.org/a.png' }])
  assert.equal(result[0].data.file, `base64://${buffer.toString('base64')}`)
  assert.equal(result[1].data.file, 'https://example.org/a.png')
  await assert.rejects(encodeMessage({ type: 'image', file: buffer }, { media: { inlineLimitBytes: 2 } }), { code: 'MEDIA_TOO_LARGE' })
  await assert.rejects(encodeMessage({ type: 'image', file: `base64://${buffer.toString('base64')}` }, { media: { inlineLimitBytes: 2 } }), { code: 'MEDIA_TOO_LARGE' })
})

test('local media is inlined by default; shared mode respects path boundary', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'llbot-test-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'image.bin')
  await fs.writeFile(filename, 'image')
  assert.equal((await encodeMessage({ type: 'image', file: filename }))[0].data.file, 'base64://aW1hZ2U=')
  const result = await encodeMessage({ type: 'image', file: filename }, { media: { localFiles: 'shared', pathMappings: [{ from: directory, to: '/llbot/shared' }] } })
  assert.equal(result[0].data.file, 'file:///llbot/shared/image.bin')
  const other = path.join(directory + '-other', 'image.bin')
  const unrelated = await encodeMessage({ type: 'image', file: other }, { media: { localFiles: 'shared', pathMappings: [{ from: directory, to: '/mapped' }] } })
  assert.ok(!unrelated[0].data.file.includes('/mapped/'))
})

test('forward nodes use standard OneBot uin/name/content and tolerate Miao metadata edits', async () => {
  const forward = makeForward([{ user_id: 123, nickname: '名字', message: ['第一条', { type: 'image', file: Buffer.from('i') }] }], { uin: 321, nickname: 'bot' })
  forward.data.meta.detail.news = [{ text: '帮助摘要' }]
  assert.ok(isForward(forward))
  const nodes = await encodeForward(forward)
  assert.equal(nodes[0].data.uin, '123')
  assert.equal(nodes[0].data.name, '名字')
  assert.equal(nodes[0].data.content.length, 2)
  await assert.rejects(encodeMessage(forward), { code: 'UNSUPPORTED_NESTED_FORWARD' })
  await assert.rejects(encodeForward(makeForward([{ message: forward }], { uin: 123 })), { code: 'UNSUPPORTED_NESTED_FORWARD' })
})

test('unknown segments and file uploads fail explicitly', async () => {
  await assert.rejects(encodeMessage({ type: 'unknown' }), { code: 'UNSUPPORTED_SEGMENT' })
  await assert.rejects(encodeMessage({ type: 'file', file: '/file' }), { code: 'UNSUPPORTED_FILE_UPLOAD' })
  const json = await encodeMessage({ type: 'json', data: '{"a":1}' })
  assert.equal(json[0].data.data, '{"a":1}')
})

test('icqq string mentions, object JSON and raw screenshot buffers encode correctly', async () => {
  const [at, json, image] = await encodeMessage([
    { type: 'at', qq: 0, id: '12345' },
    { type: 'json', data: { app: 'card', meta: { foo: 1 } } },
    Buffer.from('png')
  ])
  assert.deepEqual(at.data, { qq: '12345' })
  assert.equal(JSON.parse(json.data.data).app, 'card')
  assert.equal(image.data.file, 'base64://cG5n')
})
