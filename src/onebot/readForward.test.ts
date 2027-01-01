import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getConfig } from '../config.js'
import { createReadForward } from './readForward.js'
import { resolveForwardMessage } from './forward.js'
import { mediaRefStore } from './refStore.js'
import { oneBotToUserMessage } from './message.js'
import { groupHistoryBuffer } from '../context/groupHistoryBuffer.js'

const nodes = Array.from({ length: 26 }, (_, i) => ({ sender: { nickname: '阿甲' }, content: '第' + (i + 1) + '条' }))
const event = { group_id: 7, user_id: 11, message_id: 12, message_type: 'group', message: [{ type: 'forward', data: { id: 'fake' } }] }
const reader = (e: any, budget = { calls: 0, chars: 0 }) => createReadForward(e, budget)!

test('direct conversion, buffer and old quotes display the configured preview and a usable ref', async () => {
  let calls = 0
  const onebot = { async callAction(name: string) {
    if (name === 'get_msg') return { data: event }
    calls++
    return { data: { messages: nodes } }
  } }
  const flow = await (groupHistoryBuffer as any).formatSegmentsToText(event, onebot)
  const direct = await oneBotToUserMessage(event as any, { onebot })
  assert.equal(calls, 1)
  assert.match(direct.rawText, /第10条/)
  assert.doesNotMatch(direct.rawText, /第11条/)
  assert.equal(flow.text.trim(), direct.rawText.trim())
  assert.match(flow.text, /ref:fwd_/)
  const quote = await groupHistoryBuffer.resolveQuotePrefix(7, 12, onebot)
  assert.match(quote.prefix, /第10条/)
  assert.doesNotMatch(quote.prefix, /第11条/)
  assert.match(quote.prefix, /ref:fwd_/)
  const cfg = getConfig().groupContext
  const before = { ...cfg }
  try {
    cfg.maxForwardMessages = 2
    assert.doesNotMatch((await resolveForwardMessage('x', onebot, { groupId: 7 })).text, /第3条/)
    cfg.enableForwardParse = false
    const disabled = await resolveForwardMessage('x', onebot, { groupId: 7 })
    assert.deepEqual(disabled.refs, [])
    assert.equal(createReadForward(event, { calls: 0, chars: 0 }), undefined)
    assert.equal(calls, 3)
  } finally { Object.assign(cfg, before) }
})

test('bounded preview, page size, tail, search and call limit', async () => {
  const many = nodes.map(n => ({ ...n, content: '文'.repeat(500) }))
  const preview = await resolveForwardMessage('foo', { getForwardMsg: async () => many }, { groupId: 7 })
  assert.ok(preview.text.length < 1600)
  const ref = preview.refs[0]
  const t = reader({ ...event, getForwardMsg: async () => nodes })
  assert.match(await t.run({ ref, limit: 999 }), /续读 start=21 offset=0/)
  assert.match(await t.run({ ref, start: -2 }), /#25 .*第25条/)
  assert.match(await t.run({ ref, keyword: '第23条' }), /#23 /)
  assert.match(await t.run({ ref, keyword: 'missing' }), /没有匹配/)
  assert.match(await t.run({ ref }), /额度/)
})

test('rejects cross-group, cross-peer, unscoped and expired references before fetching', async () => {
  let calls = 0
  const getForwardMsg = async () => { calls++; return nodes }
  const group = mediaRefStore.saveForward({ forwardId: 'x', groupId: 7 })
  const peer = mediaRefStore.saveForward({ forwardId: 'x', peerId: 5 })
  const none = mediaRefStore.saveForward({ forwardId: 'x' })
  const expired = mediaRefStore.saveForward({ forwardId: 'x', groupId: 7 })
  mediaRefStore.get(expired)!.createdAt = 0
  for (const [ref, scope] of [[group, { group_id: 8 }], [group, { user_id: 7 }], [peer, { user_id: 6 }],
    [peer, { group_id: 5 }], [none, {}], [expired, event], ['x', event]] as const) {
    assert.match(await reader({ ...scope, getForwardMsg }).run({ ref }), /无此转发/)
  }
  assert.equal(calls, 0)
  assert.match(await reader({ user_id: 5, getForwardMsg }).run({ ref: peer }), /第1条/)
})

test('long single node resumes at exact Unicode boundaries within the aggregate budget', async () => {
  const budget = { calls: 0, chars: 0 }
  const ref = mediaRefStore.saveForward({ forwardId: 'x', groupId: 7 })
  const text = '🧋'.repeat(8000)
  const t = reader({ ...event, getForwardMsg: async () => [{ content: text }] }, budget)
  let offset = 0
  for (let i = 0; i < 3; i++) {
    const page = await t.run({ ref, start: 1, offset })
    assert.ok(page.length <= 4000)
    const part = page.match(/#1 群友：(.*)\n/)![1]
    assert.ok(part.isWellFormed())
    assert.equal(part, text.slice(offset, offset + part.length))
    offset += part.length
    if (i < 2) assert.ok(page.includes('start=1 offset=' + offset))
    else assert.match(page, /额度/)
  }
  assert.ok(budget.chars <= 12000)
  assert.match(await t.run({ ref }), /额度/)
})

test('private nested forwards retain peer ownership and attachments are refs only', async () => {
  const ref = mediaRefStore.saveForward({ forwardId: 'parent', peerId: 5 })
  const raw = [{ sender: { user_id: 55 }, content: [
    { type: 'image', data: { url: 'https://example.invalid/image' } },
    { type: 'file', data: { name: 'test.txt' } }, { type: 'forward', data: { id: 'child' } },
  ] }]
  const t = reader({ user_id: 5, getForwardMsg: async (id: string) => id === 'parent' ? raw : nodes })
  const first = await t.run({ ref })
  assert.match(first, /ref:img_/)
  assert.match(first, /ref:file_/)
  assert.doesNotMatch(first, /example.invalid/)
  const child = first.match(/ref:(fwd_\w+)/)![1]
  assert.match(await t.run({ ref: child }), /第1条/)
})
test('a single node with thousands of images only allocates refs for the visible window', async () => {
  const ref = mediaRefStore.saveForward({ forwardId: 'many', groupId: 7 })
  const t = reader({ ...event, getForwardMsg: async () => [{
    content: Array.from({ length: 1500 }, () => ({ type: 'image', data: { file: 'sample' } })),
  }] })
  const page = await t.run({ ref })
  const refs = mediaRefStore.extractRefsFromText(page)
  assert.ok(refs.length > 100 && refs.every(id => mediaRefStore.get(id)?.type === 'image'))
  assert.ok(mediaRefStore.get(ref))
  const offset = Number(page.match(/offset=(\d+)/)?.[1])
  assert.ok(offset > 0)
  const next = await t.run({ ref, offset })
  assert.match(next, /#1 群友：\[图片 ref:img_/)
  assert.doesNotMatch(next, /img_00000000/)
})
