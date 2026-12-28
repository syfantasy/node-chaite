import fs from 'node:fs'
import path from 'node:path'
import { AppConfig, getConfig } from './config.js'

export interface CheckResult {
  allow: boolean
  reason?: string
}

export interface MinimalMessageEvent {
  message_type: 'group' | 'private'
  user_id: number | string
  group_id?: number | string
}

export interface TimedBanItem {
  targetId: number
  type: 'user' | 'group'
  expireAt: number // 时间戳 (毫秒)
  reason?: string
}

const timedBans = new Map<string, TimedBanItem>()
const TIMED_BANS_FILE = () => path.join(process.env.CHAITE_DATA_DIR || path.join(process.cwd(), 'data'), 'timed_bans.json')

function loadTimedBansFromDisk(): void {
  try {
    const filePath = TIMED_BANS_FILE()
    if (!fs.existsSync(filePath)) return
    const raw = fs.readFileSync(filePath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const now = Date.now()
    for (const item of parsed) {
      if (item && typeof item.targetId === 'number' && (item.type === 'user' || item.type === 'group') && typeof item.expireAt === 'number' && item.expireAt > now) {
        timedBans.set(`${item.type}_${item.targetId}`, item)
      }
    }
  } catch {}
}

function saveTimedBansToDisk(): void {
  try {
    const now = Date.now()
    const active: TimedBanItem[] = []
    for (const [k, item] of timedBans.entries()) {
      if (item.expireAt > now) {
        active.push(item)
      } else {
        timedBans.delete(k)
      }
    }
    const filePath = TIMED_BANS_FILE()
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    if (active.length === 0) {
      if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true })
      return
    }
    fs.writeFileSync(filePath, JSON.stringify(active, null, 2), 'utf-8')
  } catch {}
}

loadTimedBansFromDisk()

/**
 * 解析时长字符串 (如 "10m", "2h", "30s", "1d") 为毫秒数
 */
export function parseDuration(durationStr?: string): number | null {
  if (!durationStr) return null
  const match = durationStr.trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d|秒|分|小时|天)?$/i)
  if (!match) return null
  const num = parseFloat(match[1])
  const unit = (match[2] || 'm').toLowerCase()
  switch (unit) {
    case 's':
    case '秒':
      return Math.round(num * 1000)
    case 'm':
    case '分':
      return Math.round(num * 60 * 1000)
    case 'h':
    case '小时':
      return Math.round(num * 3600 * 1000)
    case 'd':
    case '天':
      return Math.round(num * 86400 * 1000)
    default:
      return Math.round(num * 60 * 1000)
  }
}

/**
 * 设置目标封禁 (支持时限，以供模型工具或管理员指令调用)
 */
export function banTarget(
  targetId: number,
  type: 'user' | 'group',
  durationMs?: number | null,
  reason?: string
): { isPermanent: boolean; expireAt?: number } {
  const key = `${type}_${targetId}`
  if (!durationMs || durationMs <= 0) {
    timedBans.delete(key)
    saveTimedBansToDisk()
    return { isPermanent: true }
  }

  const expireAt = Date.now() + durationMs
  timedBans.set(key, { targetId, type, expireAt, reason })
  saveTimedBansToDisk()
  return { isPermanent: false, expireAt }
}

/**
 * 解除目标封禁
 */
export function unbanTarget(targetId: number, type: 'user' | 'group'): void {
  const key = `${type}_${targetId}`
  if (timedBans.delete(key)) {
    saveTimedBansToDisk()
  }
}

/**
 * 检查目标是否被封禁 (自动清理已过期项)
 */
export function isTargetBanned(targetId: number | string, type: 'user' | 'group', config?: AppConfig): boolean {
  const tid = String(targetId)
  if (!tid || tid === '0' || tid === 'NaN') return false
  const cfg = config || getConfig()
  if (type === 'user' && cfg?.management?.blackUsers?.some(u => String(u) === tid)) {
    return true
  }
  if (type === 'group' && cfg?.management?.blackGroups?.some(g => String(g) === tid)) {
    return true
  }

  const key = `${type}_${tid}`
  const item = timedBans.get(key)
  if (item) {
    if (Date.now() < item.expireAt) {
      return true
    } else {
      timedBans.delete(key) // 过期自动解黑
      saveTimedBansToDisk()
    }
  }

  return false
}

// 暴露给全局供任意插件与大模型 Tool 自发调用
;(globalThis as any).banManager = {
  banTarget,
  unbanTarget,
  isTargetBanned,
  parseDuration,
  getTimedBans: () => Array.from(timedBans.values()),
}

/**
 * 生效的主人列表：面板配置（config.management.masterUsers）优先；
 * 未配置时回退宿主注入的 event.masters（如 Yunzai other.yaml 的 masterQQ）。
 * 两者皆无时返回空数组（调用方自行决定「无配置=全员主人」语义）。
 */
export function getEffectiveMasters(event: any, config: AppConfig = getConfig()): number[] {
  const panel = Array.isArray(config.management?.masterUsers) ? config.management.masterUsers : []
  if (panel.length > 0) return panel.map(Number).filter(Boolean)
  const host = Array.isArray(event?.masters)
    ? event.masters.map((m: any) => Number(m)).filter(Boolean)
    : []
  return host
}

export function checkPermission(event: any, config: AppConfig = getConfig()): CheckResult {
  const userId = Number(event.user_id || event.userId || event.operator_id || event.operatorId)
  const isGroup = event.message_type === 'group' || Boolean(event.group_id || event.groupId)
  const groupId = isGroup && (event.group_id || event.groupId) ? Number(event.group_id || event.groupId) : undefined

  // 1. Blacklist check (always drop blacklisted users, including timed bans)
  if (userId && isTargetBanned(userId, 'user', config)) {
    return { allow: false, reason: 'user_in_blacklist' }
  }

  // 2. Group checks
  if (isGroup) {
    if (!groupId) {
      return { allow: false, reason: 'missing_group_id' }
    }
    if (isTargetBanned(groupId, 'group', config)) {
      return { allow: false, reason: 'group_in_blacklist' }
    }
    // Strict group whitelist check: only allowed groups can trigger the bot
    if (config.management?.whiteGroups?.length > 0 && !config.management.whiteGroups.some(g => String(g) === String(groupId))) {
      return { allow: false, reason: 'group_not_in_whitelist' }
    }
  } else {
    // 3. Private message checks
    const effectiveMasters = getEffectiveMasters(event, config)
    if (!config.chat.allowPrivate) {
      const isMaster = effectiveMasters.some(m => String(m) === String(userId))
      if (!isMaster) {
        return { allow: false, reason: 'private_chat_disabled' }
      }
    }
    if (config.management?.whiteUsers?.length > 0) {
      const isWhitelisted = config.management.whiteUsers.some(u => String(u) === String(userId))
      const isMaster = effectiveMasters.some(m => String(m) === String(userId))
      if (!isWhitelisted && !isMaster) {
        return { allow: false, reason: 'user_not_in_whitelist' }
      }
    }
  }

  return { allow: true }
}
