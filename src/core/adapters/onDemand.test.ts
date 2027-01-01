import '../index.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mountOnDemand } from './onDemand.js'
import { SqliteDriver } from '../storage/driver/sqlite.js'
import { SqlToolsGroupStorage } from '../storage/sql/tool_groups_storage.js'
import { AbstractClient } from './clients.js'
import type { Tool } from '../types/tools.js'

function tool(name: string, shortDescription?: string): Tool {
  return { name, type: 'function', shortDescription, async run() { return 'ok' },
    function: { name, description: name + '完整描述', parameters: { type: 'object', properties: {}, required: [] } } }
}
const names = (list: Tool[]) => list.map(t => t.function.name)
const a = tool('a', '摘要'), b = tool('b'), c = tool('c')

test('directory is stable, atomic, append-only and scoped to one request', async () => {
  const active = new Set<string>()
  const mount = () => mountOnDemand([a], [a, b, b, c], active)
  const initial = mount()
  assert.deepEqual(names(initial), ['a', 'activate_tools'])
  assert.match(initial[1].function.description, /b完整描述/)
  assert.doesNotMatch(initial[1].function.description, /a完整描述/)
  await initial[1].run({ tools: ['b', 'missing'] })
  assert.equal(active.size, 0)
  await initial[1].run({ tools: ['c', 'b', 'c'] })
  await initial[1].run({ tools: ['c'] })
  assert.deepEqual(names(mount()), ['a', 'activate_tools', 'c', 'b'])
  assert.deepEqual(mount()[1].function, initial[1].function)
  const fresh = mountOnDemand([], [a], new Set())
  assert.deepEqual(names(fresh), ['activate_tools'])
  assert.match(fresh[0].function.description, /摘要/)
  assert.doesNotMatch(fresh[0].function.description, /完整描述/)
})

test('resident priority, explicit toolChoice, collisions and allowlists', async () => {
  assert.deepEqual(names(mountOnDemand([a], [a], new Set())), ['a'])
  const list = mountOnDemand([], [a, b], new Set(), ['activate_tools', 'b'])
  assert.doesNotMatch(list[0].function.description, /摘要/)
  assert.deepEqual(names(mountOnDemand([a], [b, c], new Set(), ['b'])), ['b'])
  assert.deepEqual(names(mountOnDemand([tool('activate_tools')], [a], new Set())), ['activate_tools', 'a'])
  assert.deepEqual(names(mountOnDemand([], [a, b], new Set(), undefined, { type: 'specified', tools: ['a'] })), ['activate_tools', 'a'])
})

test('existing SQLite group gets a nullable column, new settings round trip', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'chaite-groups-'))
  const driver = new SqliteDriver(path.join(dir, 'test.db'))
  await driver.ready()
  try {
    await driver.exec('CREATE TABLE tools_groups (id TEXT PRIMARY KEY, name TEXT, toolIds TEXT)')
    await driver.run('INSERT INTO tools_groups (id,name,toolIds) VALUES (?,?,?)', ['g','g','["a","plugin:p:b"]'])
    const groups = new SqlToolsGroupStorage(driver)
    const old = (await groups.getItem('g'))!
    assert.deepEqual(old.onDemandToolIds, [])
    old.onDemandToolIds = ['missing', 'plugin:p:b', 'plugin:p:b']
    await groups.setItem('g', old)
    assert.deepEqual((await groups.getItem('g'))?.onDemandToolIds, ['plugin:p:b'])
  } finally {
    await driver.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('real client recursion exposes native functions only after activation and clears on next message', async () => {
  const seen: string[][] = []
  const saved: any[] = []
  const client = new AbstractClient({ apiKey: 'test', historyManager: {
    async getHistory() { return [...saved] }, async saveHistory(m: any) { saved.push(m) },
  } as any })
  client.context.chaite = {
    getGlobalConfig: () => undefined, getOperationLogManager: () => undefined,
    getToolsGroupManager: () => ({ getInstance: async () => ({ toolIds: ['a', 'b'], onDemandToolIds: ['b'] }) }),
    getToolsManager: () => ({ getInstanceT: async (id: string) => ({ name: id, code: '' }), getInstance: async (id: string) => id === 'a' ? a : b }),
  } as any
  client._sendMessage = async () => {
    seen.push(names(client.tools))
    const next = seen.length === 1 ? { name: 'activate_tools', arguments: { tools: ['b'] } }
      : seen.length === 2 ? { name: 'b', arguments: {} } : undefined
    return { role: 'assistant', id: String(seen.length), usage: {}, content: [{ type: 'text', text: 'ok' }],
      toolCalls: next ? [{ id: String(seen.length), type: 'function', function: next }] : undefined } as any
  }
  for (let i = 0; i < 2; i++) {
    await client.sendMessage({ role: 'user', content: [{ type: 'text', text: 'test' }] }, { toolGroupId: ['g'] })
  }
  const initial = ['a', 'activate_tools']
  assert.deepEqual(seen, [initial, [...initial, 'b'], [...initial, 'b'], initial])
  assert.equal(saved.filter(m => m.role === 'tool')[1].content[0].content, 'ok')
})
test('default_local stays resident; plugin and ReadForward may be deferred in a custom group', async () => {
  const client = new AbstractClient({ apiKey: 'test' })
  const ids = ['plugin:p:b', 'builtin:ReadForward']
  client.context.setEvent({ group_id: 7, getForwardMsg: async () => [] } as any)
  client.context.chaite = {
    getToolsGroupManager: () => ({ getInstance: async () => ({ toolIds: ids, onDemandToolIds: ids }) }),
    getToolsManager: () => ({ listInstances: async () => [] }),
  } as any
  const previous = (globalThis as any).chaitePluginManager
  try {
    ;(globalThis as any).chaitePluginManager = { getAllTools: () => [b], plugins: new Map([['p', { tools: [b] }]]) }
    assert.deepEqual(names(await client.fullfillTools()), ['b', 'ReadForward'])
    assert.deepEqual(names(await client.fullfillTools(['custom', 'default_local'])), ['b', 'ReadForward'])
    const active = new Set<string>()
    const dir = await client.fullfillTools(['custom'], active)
    assert.deepEqual(names(dir), ['activate_tools'])
    await dir[0].run({ tools: ['ReadForward', 'b'] })
    assert.deepEqual(names(await client.fullfillTools(['custom'], active)), ['activate_tools', 'ReadForward', 'b'])
  } finally { (globalThis as any).chaitePluginManager = previous }
})
test('Gemini keeps the directory in functionDeclarations, leaving system and user text alone', async () => {
  const { buildGeminiRequest } = await import('./impl/gemini/request.js')
  const active = new Set<string>()
  const build = () => buildGeminiRequest([{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    mountOnDemand([a], [b], active), { model: 'gemini-helium', systemOverride: 'system' } as any)
  const before = (await build()).request
  active.add('b')
  const after = (await build()).request
  assert.equal(after.config?.systemInstruction, 'system')
  assert.deepEqual(before.contents, after.contents)
  const first = (before.config?.tools?.[0] as any).functionDeclarations
  const second = (after.config?.tools?.[0] as any).functionDeclarations
  assert.deepEqual(first.map(t => t.name), ['a', 'activate_tools'])
  assert.deepEqual(second.slice(0, 2), first)
  assert.deepEqual(second[2].parametersJsonSchema, b.function.parameters)
})
