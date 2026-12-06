export const name = '戳一戳互动 (poke)'
export const version = '1.3.0'
export const description = '捕获戳一戳事件，支持连戳防抖聚合与单会话并发限制，防止连点模块打爆模型'

const DEFAULT_RESPONSES = [
  '再戳，再戳就把你吃掉！( >﹏< )',
  '手戳麻了吗？哼！',
  '别戳啦，在忙呢！(・∀・)',
  '戳我有优惠券领吗？',
  '干嘛戳我呀？(·•᷄ࡤ•᷅)',
  '别戳了，再戳要报废了~',
  ' ( ▔___▔ ) 谁在戳我？',
  '要被你戳痛了啦！QAQ',
  '找本宝有什么事吗？',
  '戳戳戳，就知道戳！(o・ω・o)'
]

export default async function setup(ctx) {
  const logger = ctx.logger

  // 会话级防抖桶与并发锁：key 为 group:<gid> 或 private:<uid>
  const pendingBuckets = new Map()
  const inFlightSessions = new Set()

  if (typeof ctx.onDestroy === 'function') {
    ctx.onDestroy(() => {
      for (const bucket of pendingBuckets.values()) {
        if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer)
        if (bucket.maxWaitTimer) clearTimeout(bucket.maxWaitTimer)
      }
      pendingBuckets.clear()
      inFlightSessions.clear()
    })
  }

  function buildPokeSummary(countsMap, totalCount) {
    if (totalCount <= 1) return '[戳了你一下]'
    if (countsMap.size <= 1) {
      return `[连续戳了你 ${totalCount} 下]`
    }
    const parts = Array.from(countsMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map(item => `${item.name || item.userId} ${item.count}下`)
      .join('、')
    return `[多位群友连续戳了你共 ${totalCount} 下（${parts}）]`
  }

  async function executePokeReply(sessionKey, latestEvent, countsMap, totalCount) {
    if (inFlightSessions.has(sessionKey)) {
      logger.info(`会话 [${sessionKey}] 正在处理上一轮戳一戳回复，已跳过并发触发`)
      return
    }
    inFlightSessions.add(sessionKey)

    const cfg = ctx.config || {}
    try {
      const summaryText = buildPokeSummary(countsMap, totalCount)
      logger.info(`触发戳一戳聚合响应 [${sessionKey}]: ${summaryText}`)

      // 反戳逻辑：按聚合后的操作者去重各反戳 1 次，避免连戳 20 下反戳 20 下触发风控
      if (cfg.pokeBack && latestEvent.groupId && latestEvent.callAction) {
        const uniqueUsers = Array.from(countsMap.keys()).slice(0, 3)
        uniqueUsers.forEach((uid, idx) => {
          setTimeout(() => {
            latestEvent.callAction('group_poke', {
              group_id: Number(latestEvent.groupId),
              user_id: Number(uid),
            }).catch(() => {})
          }, 500 + idx * 400)
        })
      }

      const mode = cfg.mode || 'ai'
      if (mode === 'ai') {
        latestEvent._pokeAiTriggered = true
        latestEvent._pokeSummaryText = summaryText
        if (cfg.presetId) {
          latestEvent.presetId = cfg.presetId
        }
        if (typeof ctx.dispatchPipeline === 'function') {
          await ctx.dispatchPipeline(latestEvent)
        } else {
          logger.warn('当前 Chaite 核心未暴露 dispatchPipeline，无法异步派发防抖后的戳一戳事件')
        }
        return
      }

      // 固定词库模式
      let responses = DEFAULT_RESPONSES
      if (typeof cfg.responses === 'string' && cfg.responses.trim()) {
        responses = cfg.responses.split('\n').map((s) => s.trim()).filter(Boolean)
      } else if (Array.isArray(cfg.responses) && cfg.responses.length > 0) {
        responses = cfg.responses.filter(Boolean)
      }

      const replyText = responses[Math.floor(Math.random() * responses.length)]
      if (typeof latestEvent.reply === 'function') {
        await latestEvent.reply(replyText)
      }
      // 固定词库模式下也通过受控只追加接口将触发机器人的戳与回复记入群聊流水
      if (latestEvent.groupId && typeof ctx.appendGroupFlow === 'function') {
        const appCfg = globalThis.chaiteConfig || ctx.getAppConfig?.()
        const adapter = ctx.getAdapter?.('onebot') || latestEvent.client
        const botUin = adapter?.getSelfId ? adapter.getSelfId() : appCfg?.onebot?.botUin
        ctx.appendGroupFlow(latestEvent.groupId, {
          userId: latestEvent.userId || latestEvent.operatorId,
          nickname: latestEvent.sender?.nickname || '',
          card: latestEvent.sender?.card || '',
          text: summaryText,
        })
        if (replyText) {
          ctx.appendGroupFlow(latestEvent.groupId, {
            userId: botUin || 'bot',
            nickname: 'Bot',
            card: 'Bot',
            role: 'bot',
            text: replyText,
          })
        }
      }
    } catch (err) {
      logger.error('处理戳一戳响应失败:', err)
    } finally {
      inFlightSessions.delete(sessionKey)
    }
  }

  function flushBucket(sessionKey) {
    const bucket = pendingBuckets.get(sessionKey)
    if (!bucket) return
    pendingBuckets.delete(sessionKey)
    if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer)
    if (bucket.maxWaitTimer) clearTimeout(bucket.maxWaitTimer)
    void executePokeReply(sessionKey, bucket.latestEvent, bucket.counts, bucket.totalCount)
  }

  ctx.onPoke(async (event) => {
    const cfg = ctx.config || {}
    if (cfg.enabled === false) {
      return true
    }
    const adapter = ctx.getAdapter?.('onebot') || event.client
    const appConfig = globalThis.chaiteConfig || ctx.getAppConfig?.()
    const selfId = adapter?.getSelfId ? adapter.getSelfId() : appConfig?.onebot?.botUin

    const isSelfPoke =
      Boolean(event.isSelfPoke) ||
      (Boolean(selfId) && String(event.targetId) === String(selfId))

    // 别人互戳：直接忽略消费
    if (!isSelfPoke) {
      return true
    }

    const userId = String(event.userId || event.operatorId || '')
    const isBanned = globalThis.banManager?.isTargetBanned
      ? globalThis.banManager.isTargetBanned(userId, 'user', appConfig)
      : false
    if (isBanned) {
      logger.info(`黑名单用户 [${userId}] 戳了机器人，已直接拦截阻断`)
      return true
    }

    const sessionKey = event.groupId ? `group:${event.groupId}` : `private:${userId}`

    // 单会话并发限制：AI 正在回复当前会话的戳一戳时，直接拦截后续连戳
    if (inFlightSessions.has(sessionKey)) {
      logger.debug?.(`会话 [${sessionKey}] 正在回复戳一戳中，忽略并发连戳 (from ${userId})`)
      return true
    }

    const rawDebounce = Number(cfg.debounceSec)
    const debounceMs = Number.isFinite(rawDebounce) && rawDebounce >= 0 ? Math.round(rawDebounce * 1000) : 2500
    const rawMaxWait = Number(cfg.maxWaitSec)
    const maxWaitMs = Number.isFinite(rawMaxWait) && rawMaxWait > 0 ? Math.round(rawMaxWait * 1000) : 6000

    const senderName = event.sender?.card || event.sender?.nickname || userId

    // 若防抖设为 0，直接带并发锁执行
    if (debounceMs <= 0) {
      const counts = new Map([[userId, { userId, name: senderName, count: 1 }]])
      void executePokeReply(sessionKey, event, counts, 1)
      return true
    }

    let bucket = pendingBuckets.get(sessionKey)
    if (!bucket) {
      bucket = {
        latestEvent: event,
        counts: new Map(),
        totalCount: 0,
        debounceTimer: null,
        maxWaitTimer: null,
      }
      pendingBuckets.set(sessionKey, bucket)
      bucket.maxWaitTimer = setTimeout(() => flushBucket(sessionKey), Math.max(maxWaitMs, debounceMs))
    }

    bucket.latestEvent = event
    bucket.totalCount += 1
    const prev = bucket.counts.get(userId)
    if (prev) {
      prev.count += 1
      if (senderName) prev.name = senderName
    } else {
      bucket.counts.set(userId, { userId, name: senderName, count: 1 })
    }

    if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer)
    bucket.debounceTimer = setTimeout(() => flushBucket(sessionKey), debounceMs)

    // 返回 true 消费原始事件，等待防抖聚合后由 dispatchPipeline 统一派发
    return true
  })
}
