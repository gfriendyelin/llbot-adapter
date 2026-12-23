import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { parse } from 'yaml'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig, validateConfig } from '../lib/config.js'
const defaults = parse(await fs.readFile(new URL('../config/default.yaml', import.meta.url), 'utf8'))

test('defaults validate; env token has precedence without mutation', () => {
  const input = structuredClone(defaults)
  input.connection.token = 'local'
  const config = validateConfig(input, { LLBOT_ACCESS_TOKEN: 'environment' })
  assert.equal(config.connection.token, 'environment')
  assert.equal(input.connection.token, 'local')
})

test('v0.1 forward settings gain safe v0.2 defaults without rewriting the user file', async t => {
  const path = await fs.mkdtemp(join(tmpdir(), 'llbot-upgrade-'))
  t.after(() => fs.rm(path, {recursive:true,force:true}))
  await fs.copyFile(new URL('../config/default.yaml', import.meta.url),join(path,'default.yaml'))
  const old = 'enabled: true\nconnection:\n  mode: forward-ws\n  url: ws://127.0.0.1:3939\nevents:\n  maxQueue: 37\n'
  await fs.writeFile(join(path,'config.yaml'),old)
  const {config,created} = await loadConfig(pathToFileURL(path + sep),{})
  assert.equal(created,false)
  assert.equal(config.connection.url,'ws://127.0.0.1:3939')
  assert.equal(config.connection.reverse.port,3002)
  assert.equal(config.compatibility.nestedForward,'reject')
  assert.deepEqual([config.events.maxQueue,config.events.notices,config.events.requests],[37,false,false])
  assert.equal(await fs.readFile(join(path,'config.yaml'),'utf8'),old)
})

test('invalid URL, missing remote token, accidental boolean strings, invalid limits rejected', () => {
  for (const mutate of [
    c => { c.connection.url = 'ws://127.0.0.1:3001/event' },
    c => { c.connection.url = 'ws://example.org' },
    c => { c.connection.url = 'ws://127.0.0.1:3001?access_token=secret' },
    c => { c.connection.mode = 'reverse-ws' },
    c => { c.enabled = 'false' },
    c => { c.account = null },
    c => { c.account.expectedSelfId = true },
    c => { c.events.concurrency = -1 },
    c => { c.connection.maxPayloadBytes = 1024 }
  ]) {
    const config = structuredClone(defaults)
    mutate(config)
    assert.throws(() => validateConfig(config, {}), { code: 'INVALID_CONFIG' })
  }
})
