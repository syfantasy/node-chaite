import fs from 'node:fs';
import path from 'node:path';
import { estimateTokens } from './tokenEstimator.js';
import { parseJsonCard, parseXmlCard } from './cardParser.js';
import { mediaRefStore } from '../onebot/refStore.js';
import { getConfig, resolveRootDataDir } from '../config.js';
export class GroupMessageRefStore {
    constructor() {
        // groupId -> Map<seq, EphemeralGroupMessage>
        this.turnRefs = new Map();
        // groupId -> Map<messageIdStr, EphemeralGroupMessage>
        this.idRefs = new Map();
    }
    static getInstance() {
        if (!GroupMessageRefStore.instance) {
            GroupMessageRefStore.instance = new GroupMessageRefStore();
        }
        return GroupMessageRefStore.instance;
    }
    static { this.MAX_GROUPS = 200; }
    static { this.MAX_MESSAGES_PER_GROUP = 500; }
    registerTurn(groupId, messages) {
        const gid = String(groupId);
        if (!this.turnRefs.has(gid) && this.turnRefs.size >= GroupMessageRefStore.MAX_GROUPS) {
            const oldestGid = this.turnRefs.keys().next().value;
            if (oldestGid !== undefined) {
                this.turnRefs.delete(oldestGid);
                this.idRefs.delete(oldestGid);
            }
        }
        const seqMap = new Map();
        const idMap = new Map();
        const slice = messages.length > GroupMessageRefStore.MAX_MESSAGES_PER_GROUP
            ? messages.slice(-GroupMessageRefStore.MAX_MESSAGES_PER_GROUP)
            : messages;
        for (const m of slice) {
            seqMap.set(m.seq, m);
            if (m.messageId !== undefined && m.messageId !== null && m.messageId !== '') {
                idMap.set(String(m.messageId), m);
            }
        }
        this.turnRefs.set(gid, seqMap);
        this.idRefs.set(gid, idMap);
    }
    appendMessage(groupId, message) {
        const gid = String(groupId);
        let seqMap = this.turnRefs.get(gid);
        let idMap = this.idRefs.get(gid);
        if (!seqMap) {
            if (this.turnRefs.size >= GroupMessageRefStore.MAX_GROUPS) {
                const oldestGid = this.turnRefs.keys().next().value;
                if (oldestGid !== undefined) {
                    this.turnRefs.delete(oldestGid);
                    this.idRefs.delete(oldestGid);
                }
            }
            seqMap = new Map();
            this.turnRefs.set(gid, seqMap);
        }
        if (!idMap) {
            idMap = new Map();
            this.idRefs.set(gid, idMap);
        }
        seqMap.set(message.seq, message);
        if (message.messageId !== undefined && message.messageId !== null && message.messageId !== '') {
            idMap.set(String(message.messageId), message);
        }
        if (seqMap.size > GroupMessageRefStore.MAX_MESSAGES_PER_GROUP) {
            const oldestSeq = seqMap.keys().next().value;
            if (oldestSeq !== undefined) {
                const removed = seqMap.get(oldestSeq);
                seqMap.delete(oldestSeq);
                if (removed?.messageId !== undefined && removed.messageId !== null && removed.messageId !== '') {
                    idMap.delete(String(removed.messageId));
                }
            }
        }
    }
    /**
     * 解析目标消息：支持传入流动序号（如 "#1"、"1" 或 1）或者原始消息 messageId
     */
    resolve(groupId, target) {
        const gid = String(groupId);
        const seqMap = this.turnRefs.get(gid);
        const idMap = this.idRefs.get(gid);
        if (!seqMap && !idMap)
            return undefined;
        const cleaned = typeof target === 'string' ? target.trim().replace(/^#/, '') : String(target);
        const num = Number(cleaned);
        // 1. 若是有效序号数字，优先查当前轮次动态序号 (1 ~ N)
        if (!isNaN(num) && seqMap && seqMap.has(num)) {
            return seqMap.get(num);
        }
        // 2. 查原始 messageId
        if (idMap && idMap.has(cleaned)) {
            return idMap.get(cleaned);
        }
        return undefined;
    }
    getMessages(groupId) {
        const gid = String(groupId);
        const seqMap = this.turnRefs.get(gid);
        if (!seqMap)
            return [];
        return Array.from(seqMap.values());
    }
    clear(groupId) {
        const gid = String(groupId);
        this.turnRefs.delete(gid);
        this.idRefs.delete(gid);
    }
    clearAll() {
        this.turnRefs.clear();
        this.idRefs.clear();
    }
}
export const groupMessageRefStore = GroupMessageRefStore.getInstance();
export function parseCqMessageToSegments(content) {
    const segments = [];
    const cqRegex = /\[CQ:([a-zA-Z0-9_\-]+)(?:,([^\]]*))?\]/g;
    let lastIndex = 0;
    let match;
    while ((match = cqRegex.exec(content)) !== null) {
        if (match.index > lastIndex) {
            const text = content.slice(lastIndex, match.index);
            if (text)
                segments.push({ type: 'text', data: { text } });
        }
        const type = match[1];
        const rawParams = match[2] || '';
        const data = {};
        if (rawParams) {
            const parts = rawParams.split(',');
            for (const p of parts) {
                const eqIdx = p.indexOf('=');
                if (eqIdx !== -1) {
                    const key = p.slice(0, eqIdx).trim();
                    const val = p.slice(eqIdx + 1).trim();
                    data[key] = val;
                }
            }
        }
        segments.push({ type, data });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < content.length) {
        const text = content.slice(lastIndex);
        if (text)
            segments.push({ type: 'text', data: { text } });
    }
    return segments;
}
function extractForwardIdFromRaw(raw) {
    if (!raw)
        return null;
    if (typeof raw === 'string') {
        const mResid = raw.match(/(?:m_resid|resid)=["']([^"']+)["']/i);
        if (mResid && mResid[1])
            return mResid[1];
        if (raw.startsWith('{') || raw.startsWith('[')) {
            try {
                const obj = JSON.parse(raw);
                const resid = obj?.meta?.detail_1?.resid || obj?.meta?.detail?.resid || obj?.resid || obj?.extra?.resid;
                if (resid)
                    return String(resid);
            }
            catch { }
        }
    }
    else if (typeof raw === 'object') {
        const resid = raw?.meta?.detail_1?.resid || raw?.meta?.detail?.resid || raw?.resid || raw?.extra?.resid;
        if (resid)
            return String(resid);
    }
    return null;
}
/**
 * 解析合并转发消息中的单条消息节点，将文本及多媒体（图片、视频、文件、语音、嵌套转发、卡片）提取并生成对应 ref
 */
export function parseForwardNodeToText(node, meta) {
    const uid = node.sender?.user_id || node.user_id || node.sender?.uin || node.uin;
    const rawName = (node.sender?.card || node.sender?.nickname || node.nickname || '').replace(/[\s\u3000]+/g, ' ').trim();
    let senderName = rawName;
    if (!senderName) {
        senderName = uid ? `QQ ${uid}` : '群友';
    }
    const rawMsg = node.message ?? node.content ?? node.raw_message ?? '';
    let segments = [];
    if (Array.isArray(rawMsg)) {
        segments = rawMsg;
    }
    else if (typeof rawMsg === 'string' && rawMsg.includes('[CQ:')) {
        segments = parseCqMessageToSegments(rawMsg);
    }
    else if (typeof rawMsg === 'string') {
        segments = [{ type: 'text', data: { text: rawMsg } }];
    }
    const parts = [];
    const imageRefs = [];
    const mediaRefs = [];
    for (const seg of segments) {
        switch (seg.type) {
            case 'text': {
                const txt = seg.data?.text || '';
                if (txt)
                    parts.push(txt);
                break;
            }
            case 'at': {
                const qq = String(seg.data?.qq || '');
                parts.push(`@${qq}`);
                break;
            }
            case 'image': {
                const url = seg.data?.url || seg.data?.file;
                const file = seg.data?.file;
                const ref = mediaRefStore.saveImage({
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    file: typeof file === 'string' ? file : undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                });
                imageRefs.push(ref);
                mediaRefs.push(ref);
                parts.push(`[图片 ref:${ref}]`);
                break;
            }
            case 'video': {
                const file = seg.data?.file || seg.data?.url || '';
                const url = seg.data?.url;
                let name = seg.data?.name || seg.data?.file_name || '';
                if (!name && typeof file === 'string') {
                    const rawName = file.split('/').pop()?.split('?')[0] || '';
                    if (rawName && rawName.includes('.'))
                        name = rawName;
                }
                const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                const ext = (extMatch ? extMatch[1] : seg.data?.ext || 'mp4').toLowerCase();
                const displayLabel = name || `视频.${ext}`;
                const ref = mediaRefStore.saveVideo({
                    file: typeof file === 'string' ? file : undefined,
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    name: displayLabel,
                    ext,
                    fileSize: Number(seg.data?.file_size || seg.data?.size || 0) || undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                });
                mediaRefs.push(ref);
                parts.push(`[视频:${displayLabel} ref:${ref}]`);
                break;
            }
            case 'file': {
                const name = seg.data?.name || seg.data?.file_name || '';
                const file = seg.data?.file || '';
                const fileId = seg.data?.file_id || seg.data?.id || '';
                const url = seg.data?.url;
                const size = Number(seg.data?.file_size || seg.data?.size || 0) || undefined;
                const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                const ext = (extMatch ? extMatch[1] : 'file').toLowerCase();
                const displayLabel = name || (typeof file === 'string' ? file.split('/').pop()?.split('?')[0] : '') || `文件.${ext}`;
                const sizeStr = size ? ` (${(size / 1024 / 1024).toFixed(1)}MB)` : '';
                const ref = mediaRefStore.saveFile({
                    file: typeof file === 'string' ? file : undefined,
                    fileId: typeof fileId === 'string' ? fileId : undefined,
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    name: displayLabel,
                    ext,
                    fileSize: size,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                });
                mediaRefs.push(ref);
                parts.push(`[文件:${displayLabel}${sizeStr} ref:${ref}]`);
                break;
            }
            case 'record': {
                const duration = Number(seg.data?.duration || seg.data?.seconds || 0);
                const file = seg.data?.file || seg.data?.url;
                const ref = mediaRefStore.saveVoice({
                    file: typeof file === 'string' ? file : undefined,
                    url: typeof seg.data?.url === 'string' && seg.data.url.startsWith('http') ? seg.data.url : undefined,
                    duration: duration || undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                });
                mediaRefs.push(ref);
                const durStr = duration > 0 ? ` ${duration}秒` : '';
                parts.push(`[语音${durStr} ref:${ref}]`);
                break;
            }
            case 'forward': {
                const nestedFwdId = seg.data?.id;
                if (nestedFwdId) {
                    const ref = mediaRefStore.saveForward({
                        forwardId: String(nestedFwdId),
                        groupId: meta?.groupId,
                        senderId: uid,
                        messageId: meta?.messageId,
                    });
                    mediaRefs.push(ref);
                    parts.push(`[合并转发 ref:${ref}]`);
                }
                else {
                    parts.push('[合并转发]');
                }
                break;
            }
            case 'json': {
                const raw = seg.data?.data;
                const nestedFwdId = extractForwardIdFromRaw(raw);
                if (nestedFwdId) {
                    const ref = mediaRefStore.saveForward({
                        forwardId: nestedFwdId,
                        groupId: meta?.groupId,
                        senderId: uid,
                        messageId: meta?.messageId,
                    });
                    mediaRefs.push(ref);
                    parts.push(`[合并转发 ref:${ref}]`);
                }
                else {
                    parts.push(parseJsonCard(raw));
                }
                break;
            }
            case 'xml': {
                const raw = seg.data?.data;
                const nestedFwdId = extractForwardIdFromRaw(raw);
                if (nestedFwdId) {
                    const ref = mediaRefStore.saveForward({
                        forwardId: nestedFwdId,
                        groupId: meta?.groupId,
                        senderId: uid,
                        messageId: meta?.messageId,
                    });
                    mediaRefs.push(ref);
                    parts.push(`[合并转发 ref:${ref}]`);
                }
                else {
                    parts.push(parseXmlCard(raw));
                }
                break;
            }
            case 'face':
            case 'mface':
            case 'sface': {
                parts.push('[表情]');
                break;
            }
            default: {
                break;
            }
        }
    }
    let text = parts.join('').replace(/\r\n/g, '\n').trim();
    if (!text && typeof rawMsg === 'string') {
        text = rawMsg.trim();
    }
    return { senderName, text: text || '[空消息]', imageRefs, mediaRefs };
}
/**
 * Format string with double quotes and clean newlines
 */
function quoteStr(val) {
    if (val === undefined || val === null)
        return '""';
    const str = String(val).replace(/\r\n|\r|\n/g, ' ');
    return JSON.stringify(str);
}
function normalizeCardText(card) {
    return (card || '').replace(/[\s\u3000]+/g, ' ').trim();
}
function formatCardChangeNote(prevCard, nextCard) {
    if (prevCard === nextCard)
        return '';
    if (prevCard && nextCard)
        return ` (群名片已从"${prevCard}"改为"${nextCard}")`;
    if (prevCard && !nextCard)
        return ` (已清空群名片"${prevCard}"，恢复为昵称)`;
    return ` (已将群名片设为"${nextCard}")`;
}
export class GroupHistoryBuffer {
    constructor() {
        // groupId -> array of messages
        this.buffers = new Map();
        // Keep a maximum buffer depth per group to prevent memory leak
        this.hardCapacity = 300;
        // Persistence state (per-group JSON files under data/group_history)
        this.persistDir = path.join(resolveRootDataDir(), 'group_history');
        this.dirtyGroups = new Set();
        this.persistTimer = null;
        this.persistDebounceMs = 1500;
        this.persistMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
        // groupId:userId -> member metadata (card, nickname, title, level, etc.)
        this.memberMetaCache = new Map();
        this.loadFromDisk();
        process.once('beforeExit', () => {
            this.flushSync();
        });
    }
    getGroupFilePath(groupId) {
        const safeId = encodeURIComponent(groupId);
        return path.join(this.persistDir, `${safeId}.json`);
    }
    loadFromDisk() {
        try {
            if (!fs.existsSync(this.persistDir))
                return;
            const files = fs.readdirSync(this.persistDir);
            const now = Date.now();
            let loadedGroups = 0;
            let loadedMessages = 0;
            for (const file of files) {
                if (!file.endsWith('.json'))
                    continue;
                const filePath = path.join(this.persistDir, file);
                try {
                    const stat = fs.statSync(filePath);
                    if (now - stat.mtimeMs > this.persistMaxAgeMs) {
                        continue;
                    }
                    const raw = fs.readFileSync(filePath, 'utf8');
                    const parsed = JSON.parse(raw);
                    const gid = typeof parsed?.groupId === 'string' && parsed.groupId
                        ? parsed.groupId
                        : decodeURIComponent(file.slice(0, -5));
                    const messages = Array.isArray(parsed?.messages) ? parsed.messages : null;
                    if (!gid || !messages || messages.length === 0)
                        continue;
                    const trimmed = messages.length > this.hardCapacity
                        ? messages.slice(-this.hardCapacity)
                        : messages;
                    // 重启后 mediaRefStore 为空，清理磁盘恢复消息中的失效“幽灵媒体 ref”，
                    // 防止模型看到旧 ref 后调用 ask_about_image / ask_about_media / SendRef 报错
                    const sanitized = trimmed.map((m) => this.sanitizeExpiredMediaRefs(m));
                    this.buffers.set(gid, sanitized);
                    loadedGroups++;
                    loadedMessages += sanitized.length;
                }
                catch (err) {
                    console.warn(`[GroupHistoryBuffer] Failed to load ${file}:`, err?.message || err);
                }
            }
            if (loadedGroups > 0) {
                console.log(`[GroupHistoryBuffer] Restored ${loadedMessages} messages across ${loadedGroups} group(s) from disk`);
            }
        }
        catch (err) {
            console.warn('[GroupHistoryBuffer] Failed to scan persist dir:', err?.message || err);
        }
    }
    sanitizeExpiredMediaRefs(msg) {
        if (!msg)
            return msg;
        const replaceStaleRefs = (str) => {
            if (!str || !str.includes('ref:'))
                return str;
            return str.replace(/\bref:([a-zA-Z0-9_]+)/g, (full, refId) => {
                return mediaRefStore.get(refId) ? full : '已过期';
            });
        };
        const nextText = replaceStaleRefs(msg.text) ?? msg.text;
        const nextImageRefs = Array.isArray(msg.imageRefs)
            ? msg.imageRefs.filter((r) => Boolean(mediaRefStore.get(r)))
            : msg.imageRefs;
        return {
            ...msg,
            text: nextText,
            ...(nextImageRefs !== undefined ? { imageRefs: nextImageRefs } : {}),
        };
    }
    schedulePersist(groupId) {
        this.dirtyGroups.add(groupId);
        if (this.persistTimer)
            return;
        this.persistTimer = setTimeout(() => {
            this.persistTimer = null;
            void this.flushDirtyToDisk();
        }, this.persistDebounceMs);
        this.persistTimer.unref?.();
    }
    async flushDirtyToDisk() {
        if (this.dirtyGroups.size === 0)
            return;
        const targets = Array.from(this.dirtyGroups);
        this.dirtyGroups.clear();
        try {
            await fs.promises.mkdir(this.persistDir, { recursive: true });
        }
        catch (err) {
            console.warn('[GroupHistoryBuffer] Failed to create persist dir:', err?.message || err);
            return;
        }
        for (const gid of targets) {
            const list = this.buffers.get(gid);
            const filePath = this.getGroupFilePath(gid);
            if (!list || list.length === 0) {
                await fs.promises.rm(filePath, { force: true }).catch(() => { });
                continue;
            }
            const tmpPath = `${filePath}.tmp.${process.pid}`;
            try {
                const payload = JSON.stringify({
                    groupId: gid,
                    updatedAt: Date.now(),
                    messages: list,
                });
                await fs.promises.writeFile(tmpPath, payload, 'utf8');
                await fs.promises.rename(tmpPath, filePath);
            }
            catch (err) {
                console.warn(`[GroupHistoryBuffer] Failed to persist group ${gid}:`, err?.message || err);
                await fs.promises.rm(tmpPath, { force: true }).catch(() => { });
            }
        }
    }
    flushSync() {
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = null;
        }
        if (this.dirtyGroups.size === 0)
            return;
        const targets = Array.from(this.dirtyGroups);
        this.dirtyGroups.clear();
        try {
            fs.mkdirSync(this.persistDir, { recursive: true });
        }
        catch (err) {
            console.warn('[GroupHistoryBuffer] Failed to create persist dir on flushSync:', err?.message || err);
            return;
        }
        for (const gid of targets) {
            const list = this.buffers.get(gid);
            const filePath = this.getGroupFilePath(gid);
            if (!list || list.length === 0) {
                try {
                    fs.rmSync(filePath, { force: true });
                }
                catch { }
                continue;
            }
            const tmpPath = `${filePath}.tmp.${process.pid}`;
            try {
                const payload = JSON.stringify({
                    groupId: gid,
                    updatedAt: Date.now(),
                    messages: list,
                });
                fs.writeFileSync(tmpPath, payload, 'utf8');
                fs.renameSync(tmpPath, filePath);
            }
            catch (err) {
                console.warn(`[GroupHistoryBuffer] Failed to flushSync group ${gid}:`, err?.message || err);
                try {
                    fs.rmSync(tmpPath, { force: true });
                }
                catch { }
            }
        }
    }
    getCachedMemberMeta(groupId, userId) {
        const key = `${String(groupId)}:${String(userId)}`;
        const cached = this.memberMetaCache.get(key);
        if (cached) {
            if (Date.now() < cached.expire) {
                return {
                    card: cached.card,
                    nickname: cached.nickname,
                    cardFetched: cached.cardFetched,
                    title: cached.title,
                    level: cached.level,
                    age: cached.age,
                    sex: cached.sex,
                };
            }
            this.memberMetaCache.delete(key);
        }
        return undefined;
    }
    invalidateMemberMeta(groupId, userId) {
        const gid = String(groupId);
        if (userId !== undefined && userId !== null && String(userId) !== '') {
            this.memberMetaCache.delete(`${gid}:${String(userId)}`);
            return;
        }
        const prefix = `${gid}:`;
        for (const key of this.memberMetaCache.keys()) {
            if (key.startsWith(prefix)) {
                this.memberMetaCache.delete(key);
            }
        }
    }
    /**
     * Fetch member metadata (card, nickname, title, level) via OneBot API with caching.
     * Uses no_cache: true to bypass stale protocol-side local member caches (e.g. cleared group cards)
     * while bounding request frequency via Chaite's own 5-minute memory TTL cache.
     */
    async fetchMemberMeta(groupId, userId, onebotClient) {
        const gid = String(groupId);
        const uid = String(userId);
        if (uid === 'bot' || !uid || isNaN(Number(uid)))
            return {};
        const key = `${gid}:${uid}`;
        const cached = this.memberMetaCache.get(key);
        if (cached && Date.now() < cached.expire) {
            return {
                card: cached.card,
                nickname: cached.nickname,
                cardFetched: cached.cardFetched,
                title: cached.title,
                level: cached.level,
                age: cached.age,
                sex: cached.sex,
            };
        }
        const caller = onebotClient?.callAction || onebotClient?.callApi;
        if (!caller)
            return {};
        try {
            const res = await caller.call(onebotClient, 'get_group_member_info', {
                group_id: Number(gid),
                user_id: Number(uid),
                no_cache: true,
            });
            if (res?.data) {
                const hasCardField = typeof res.data.card === 'string';
                const card = hasCardField ? (res.data.card || undefined) : undefined;
                const nickname = typeof res.data.nickname === 'string' && res.data.nickname ? res.data.nickname : undefined;
                const title = res.data.title || undefined;
                const level = res.data.level || res.data.qq_level || undefined;
                const age = res.data.age !== undefined && res.data.age !== null ? Number(res.data.age) : undefined;
                const sex = res.data.sex || undefined;
                const now = Date.now();
                if (this.memberMetaCache.size >= 2000) {
                    for (const [k, v] of this.memberMetaCache.entries()) {
                        if (v.expire <= now)
                            this.memberMetaCache.delete(k);
                    }
                    while (this.memberMetaCache.size >= 2000) {
                        const oldestKey = this.memberMetaCache.keys().next().value;
                        if (oldestKey === undefined)
                            break;
                        this.memberMetaCache.delete(oldestKey);
                    }
                }
                this.memberMetaCache.set(key, {
                    card,
                    nickname,
                    cardFetched: hasCardField,
                    title,
                    level,
                    age,
                    sex,
                    expire: now + 5 * 60 * 1000, // 5 minutes cache
                });
                return { card, nickname, cardFetched: hasCardField, title, level, age, sex };
            }
        }
        catch { }
        return {};
    }
    collectMessageRefs(msg) {
        const refs = new Set();
        if (msg.imageRefs) {
            for (const ref of msg.imageRefs)
                refs.add(ref);
        }
        if (msg.extraRefs) {
            for (const ref of msg.extraRefs)
                refs.add(ref);
        }
        for (const ref of mediaRefStore.extractRefsFromText(msg.text)) {
            refs.add(ref);
        }
        if (msg.quotedPrefix) {
            for (const ref of mediaRefStore.extractRefsFromText(msg.quotedPrefix)) {
                refs.add(ref);
            }
        }
        return refs;
    }
    pinMessageRefs(msg) {
        for (const ref of this.collectMessageRefs(msg)) {
            mediaRefStore.pin(ref);
        }
    }
    unpinMessageRefs(msg) {
        for (const ref of this.collectMessageRefs(msg)) {
            mediaRefStore.unpin(ref);
        }
    }
    /**
     * 截断摘要文本，同时避免将形如 `[图片 ref:img_xxxx]` 的 ref 占位符从中截断
     */
    truncateSummaryPreservingRefs(summary, maxLen) {
        if (summary.length <= maxLen)
            return summary;
        // 收集被截断尾部中的完整 ref 占位块，保留摘要前缀并把遗落的 ref 块紧凑附在末尾
        const head = summary.slice(0, maxLen);
        // 如果在 [ ... ] 内部截断，回退到 '[' 之前
        const lastOpen = head.lastIndexOf('[');
        const lastClose = head.lastIndexOf(']');
        const safeHead = lastOpen > lastClose ? head.slice(0, lastOpen).trimEnd() : head.trimEnd();
        const tail = summary.slice(safeHead.length);
        const droppedRefTokens = tail.match(/\[[^\]]*\bref:[a-zA-Z0-9_]+\]/g) || [];
        const suffix = droppedRefTokens.length > 0 ? ` ... ${droppedRefTokens.slice(0, 3).join(' ')}` : '...';
        return safeHead ? `${safeHead}${suffix}` : droppedRefTokens.slice(0, 3).join(' ');
    }
    /**
     * 解析消息中的引用回复，返回双轨前缀（流水内回复 vs 远古历史引用）及新捕获的多媒体
     */
    async resolveQuotePrefix(groupId, replyMsgId, onebotClient) {
        const gid = String(groupId);
        const newImageRefs = [];
        const newExtraRefs = [];
        const list = this.buffers.get(gid) || [];
        // 1. 优先检查是否命中当前流水缓冲池中的消息
        const inBufferIdx = list.findIndex(m => String(m.messageId) === String(replyMsgId));
        if (inBufferIdx >= 0) {
            const target = list[inBufferIdx];
            const targetAuthor = target.card || target.nickname || `QQ ${target.userId}`;
            return {
                prefix: `(回复 @${targetAuthor})`,
                newImageRefs,
                newExtraRefs,
            };
        }
        // 2. 未命中流水，尝试通过协议端拉取远古历史消息
        if (onebotClient && typeof onebotClient.callAction === 'function') {
            try {
                const resp = await onebotClient.callAction('get_msg', { message_id: Number(replyMsgId) });
                const qData = resp?.data;
                if (qData) {
                    const qSender = qData.sender || {};
                    const qAuthor = qSender.card || qSender.nickname || (qSender.user_id ? `QQ ${qSender.user_id}` : '某人');
                    let summary = '';
                    const qSegs = Array.isArray(qData.message)
                        ? qData.message
                        : parseCqMessageToSegments(String(qData.raw_message || qData.message || ''));
                    for (const s of qSegs) {
                        if (s.type === 'text') {
                            summary += s.data?.text || '';
                        }
                        else if (s.type === 'image') {
                            const url = s.data?.url || s.data?.file;
                            const ref = mediaRefStore.saveImage({
                                url,
                                file: s.data?.file,
                                groupId: gid,
                                senderId: qSender.user_id,
                                messageId: replyMsgId,
                            });
                            newImageRefs.push(ref);
                            summary += ` [图片 ref:${ref}] `;
                        }
                        else if (s.type === 'record') {
                            const dur = Number(s.data?.duration || s.data?.seconds || 0);
                            const file = s.data?.file || s.data?.url;
                            const ref = mediaRefStore.saveVoice({
                                file: typeof file === 'string' ? file : undefined,
                                url: typeof s.data?.url === 'string' && s.data.url.startsWith('http') ? s.data.url : undefined,
                                duration: dur || undefined,
                                groupId: gid,
                                senderId: qSender.user_id,
                                messageId: replyMsgId,
                            });
                            newExtraRefs.push(ref);
                            summary += ` [语音${dur > 0 ? ` ${dur}秒` : ''} ref:${ref}] `;
                        }
                        else if (s.type === 'video') {
                            const file = s.data?.file || s.data?.url || '';
                            const url = s.data?.url;
                            let vName = s.data?.name || s.data?.file_name || '';
                            if (!vName && typeof file === 'string') {
                                const rawName = file.split('/').pop()?.split('?')[0] || '';
                                if (rawName && rawName.includes('.'))
                                    vName = rawName;
                            }
                            const extMatch = vName ? vName.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                            const ext = (extMatch ? extMatch[1] : s.data?.ext || 'mp4').toLowerCase();
                            const displayLabel = vName || `视频.${ext}`;
                            const ref = mediaRefStore.saveVideo({
                                file: typeof file === 'string' ? file : undefined,
                                url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                                name: displayLabel,
                                ext,
                                fileSize: Number(s.data?.file_size || s.data?.size || 0) || undefined,
                                groupId: gid,
                                senderId: qSender.user_id,
                                messageId: replyMsgId,
                            });
                            newExtraRefs.push(ref);
                            summary += ` [视频:${displayLabel} ref:${ref}] `;
                        }
                        else if (s.type === 'file') {
                            const fName = s.data?.name || s.data?.file_name || '';
                            const file = s.data?.file || '';
                            const fileId = s.data?.file_id || s.data?.id || '';
                            const url = s.data?.url;
                            const size = Number(s.data?.file_size || s.data?.size || 0) || undefined;
                            const extMatch = fName ? fName.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                            const ext = (extMatch ? extMatch[1] : 'file').toLowerCase();
                            const displayLabel = fName || (typeof file === 'string' ? file.split('/').pop()?.split('?')[0] : '') || `文件.${ext}`;
                            const sizeStr = size ? ` (${(size / 1024 / 1024).toFixed(1)}MB)` : '';
                            const ref = mediaRefStore.saveFile({
                                file: typeof file === 'string' ? file : undefined,
                                fileId: typeof fileId === 'string' ? fileId : undefined,
                                url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                                name: displayLabel,
                                ext,
                                fileSize: size,
                                groupId: gid,
                                senderId: qSender.user_id,
                                messageId: replyMsgId,
                            });
                            newExtraRefs.push(ref);
                            summary += ` [文件:${displayLabel}${sizeStr} ref:${ref}] `;
                        }
                        else if (s.type === 'forward' || ((s.type === 'json' || s.type === 'xml') && extractForwardIdFromRaw(s.data?.data))) {
                            const fwdId = s.type === 'forward' ? s.data?.id : extractForwardIdFromRaw(s.data?.data);
                            let fwdSummary = '合并转发';
                            let msgCount = 0;
                            const previewMessages = [];
                            if (fwdId && typeof onebotClient?.callAction === 'function') {
                                try {
                                    const fResp = await onebotClient.callAction('get_forward_msg', { id: fwdId });
                                    const fData = fResp?.data?.messages || fResp?.data;
                                    if (Array.isArray(fData)) {
                                        msgCount = fData.length;
                                        const samples = fData.slice(0, 3).map((node) => {
                                            const p = parseForwardNodeToText(node, { groupId: gid, messageId: replyMsgId });
                                            if (p.imageRefs.length > 0)
                                                newImageRefs.push(...p.imageRefs);
                                            if (p.mediaRefs.length > 0)
                                                newExtraRefs.push(...p.mediaRefs);
                                            previewMessages.push({ senderName: p.senderName, text: p.text });
                                            return `${p.senderName}: ${p.text.slice(0, 30)}`;
                                        });
                                        fwdSummary = `合并转发(${fData.length}条: ${samples.join('; ')})`;
                                    }
                                }
                                catch { }
                            }
                            if (fwdId) {
                                const fwdRef = mediaRefStore.saveForward({
                                    forwardId: String(fwdId),
                                    messagesCount: msgCount,
                                    summary: fwdSummary,
                                    previewMessages,
                                    groupId: gid,
                                    senderId: qSender.user_id,
                                    messageId: replyMsgId,
                                });
                                newExtraRefs.push(fwdRef);
                                summary += ` [${fwdSummary} ref:${fwdRef}] `;
                            }
                            else {
                                summary += ` [${fwdSummary}] `;
                            }
                        }
                    }
                    summary = summary.replace(/\r\n|\r|\n/g, ' ').trim();
                    summary = this.truncateSummaryPreservingRefs(summary, 70);
                    return {
                        prefix: `(引用历史 @${qAuthor}: ${summary || '[消息]'})`,
                        newImageRefs,
                        newExtraRefs,
                    };
                }
            }
            catch (err) {
                console.warn(`[GroupHistoryBuffer] Failed to resolve remote quoted message ${replyMsgId}:`, err?.message || err);
            }
        }
        return {
            prefix: `(引用消息 ${replyMsgId})`,
            newImageRefs,
            newExtraRefs,
        };
    }
    /**
     * Process and append an incoming OneBot group message to the buffer
     */
    async recordMessage(event, onebotClient) {
        if (event.message_type !== 'group' || !event.group_id)
            return;
        const groupId = String(event.group_id);
        const { text: messageText, imageRefs, extraRefs, replyMsgId } = await this.formatSegmentsToText(event, onebotClient);
        if (!messageText.trim())
            return;
        let quotedPrefix = undefined;
        if (replyMsgId) {
            const qRes = await this.resolveQuotePrefix(groupId, replyMsgId, onebotClient);
            if (qRes.prefix) {
                quotedPrefix = qRes.prefix;
            }
            if (qRes.newImageRefs && qRes.newImageRefs.length > 0) {
                imageRefs.push(...qRes.newImageRefs);
            }
            if (qRes.newExtraRefs && qRes.newExtraRefs.length > 0) {
                extraRefs.push(...qRes.newExtraRefs);
            }
        }
        const date = new Date((event.time || Math.floor(Date.now() / 1000)) * 1000);
        const timeStr = new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(date);
        const tokens = estimateTokens(messageText);
        const sender = event.sender || {};
        const uidStr = String(event.user_id || sender.user_id || 'unknown');
        const rawMsgId = event.message_id ?? event.real_id;
        const dedupeKey = rawMsgId !== undefined && rawMsgId !== null && String(rawMsgId) !== ''
            ? `id:${String(rawMsgId)}`
            : `fp:${uidStr}|${event.time || Math.floor(Date.now() / 1000)}|${messageText.slice(0, 80)}`;
        let list = this.buffers.get(groupId);
        if (!list) {
            list = [];
            this.buffers.set(groupId, list);
        }
        // 同一条消息可能从 bridge/record 与 handleMessage 两条路径各进来一次
        if (list.some((m) => m.dedupeKey === dedupeKey)) {
            return;
        }
        // 通过带 5 分钟 TTL 的 no_cache:true 成员信息校正群名片，绕过协议端清空名片后卡旧缓存的问题
        let memberMeta = this.getCachedMemberMeta(groupId, uidStr);
        if (!memberMeta && event.user_id && onebotClient) {
            memberMeta = await this.fetchMemberMeta(groupId, event.user_id, onebotClient).catch(() => undefined);
        }
        const effectiveCard = memberMeta?.cardFetched
            ? (memberMeta.card || undefined)
            : (sender.card || undefined);
        const effectiveNickname = (memberMeta?.cardFetched && memberMeta.nickname)
            ? memberMeta.nickname
            : (sender.nickname || '');
        const buffered = {
            messageId: event.message_id || event.real_id || Date.now(),
            dedupeKey,
            rawTime: event.time || Math.floor(Date.now() / 1000),
            timeStr,
            userId: uidStr,
            nickname: effectiveNickname,
            card: effectiveCard,
            role: sender.role || undefined,
            title: memberMeta?.title || sender.title || undefined,
            level: memberMeta?.level || sender.level || undefined,
            text: messageText,
            tokens,
            imageRefs: imageRefs.length > 0 ? imageRefs : undefined,
            extraRefs: extraRefs.length > 0 ? extraRefs : undefined,
            replyMsgId,
            quotedPrefix,
        };
        list.push(buffered);
        this.pinMessageRefs(buffered);
        // Hard ceiling safety
        if (list.length > this.hardCapacity) {
            const removed = list.splice(0, list.length - this.hardCapacity);
            for (const m of removed) {
                this.unpinMessageRefs(m);
            }
        }
        this.schedulePersist(groupId);
    }
    /**
     */
    async formatSegmentsToText(event, onebotClient) {
        const rawMsg = event.message;
        let segments = [];
        if (Array.isArray(rawMsg) && rawMsg.length > 0) {
            segments = rawMsg;
        }
        else if (typeof rawMsg === 'string' && rawMsg.includes('[CQ:')) {
            segments = parseCqMessageToSegments(rawMsg);
        }
        else if (typeof event.raw_message === 'string' && event.raw_message.includes('[CQ:')) {
            segments = parseCqMessageToSegments(event.raw_message);
        }
        else if (typeof rawMsg === 'string') {
            let replyMsgId = undefined;
            const cqMatch = rawMsg.match(/\[CQ:reply,id=(\d+)\]/);
            if (cqMatch)
                replyMsgId = cqMatch[1];
            return { text: rawMsg.replace(/\r\n/g, '\n'), imageRefs: [], extraRefs: [], replyMsgId };
        }
        const parts = [];
        const imageRefs = [];
        const extraRefs = [];
        let replyMsgId = undefined;
        const handleForwardSegment = async (forwardId) => {
            let preview = '';
            let msgCount = 0;
            const previewMessages = [];
            if (forwardId && onebotClient && typeof onebotClient.callAction === 'function') {
                try {
                    const resp = await onebotClient.callAction('get_forward_msg', { id: forwardId });
                    const fwdData = resp?.data?.messages || resp?.data;
                    if (Array.isArray(fwdData)) {
                        msgCount = fwdData.length;
                        const sampleNodes = fwdData.slice(0, 10);
                        const sampleStrs = [];
                        for (const node of sampleNodes) {
                            const parsed = parseForwardNodeToText(node, {
                                groupId: event.group_id,
                                messageId: event.message_id,
                            });
                            if (parsed.imageRefs.length > 0) {
                                imageRefs.push(...parsed.imageRefs);
                            }
                            if (parsed.mediaRefs.length > 0) {
                                extraRefs.push(...parsed.mediaRefs);
                            }
                            previewMessages.push({
                                senderName: parsed.senderName,
                                text: parsed.text,
                            });
                            const shortText = parsed.text.length > 50 ? parsed.text.slice(0, 50) + '...' : parsed.text;
                            sampleStrs.push(`${parsed.senderName}: ${shortText}`);
                        }
                        preview = sampleStrs.slice(0, 3).join('; ');
                    }
                }
                catch {
                    // Ignore failure to fetch forward details
                }
            }
            const ref = mediaRefStore.saveForward({
                forwardId: String(forwardId),
                messagesCount: msgCount,
                summary: preview,
                previewMessages,
                groupId: event.group_id,
                senderId: event.user_id,
                messageId: event.message_id,
            });
            extraRefs.push(ref);
            const countStr = msgCount > 0 ? ` (共 ${msgCount} 条)` : '';
            const prevStr = preview ? ` 概要: ${preview}` : '';
            parts.push(`[合并转发${countStr}${prevStr} ref:${ref}]`);
        };
        for (const seg of segments) {
            switch (seg.type) {
                case 'text': {
                    const txt = seg.data?.text || '';
                    if (txt)
                        parts.push(txt);
                    break;
                }
                case 'at': {
                    const qq = String(seg.data?.qq);
                    parts.push(`@${qq}`);
                    break;
                }
                case 'image': {
                    const url = seg.data?.url || seg.data?.file;
                    const ref = mediaRefStore.saveImage({
                        url,
                        file: seg.data?.file,
                        groupId: event.group_id,
                        senderId: event.user_id,
                        messageId: event.message_id,
                    });
                    imageRefs.push(ref);
                    parts.push(`[图片 ref:${ref}]`);
                    break;
                }
                case 'record': {
                    // Voice message
                    const duration = Number(seg.data?.duration || 0);
                    const file = seg.data?.file || seg.data?.url;
                    const ref = mediaRefStore.saveVoice({
                        file,
                        url: seg.data?.url,
                        duration,
                        groupId: event.group_id,
                        senderId: event.user_id,
                        messageId: event.message_id,
                    });
                    const durStr = duration > 0 ? ` ${duration}秒` : '';
                    parts.push(`[语音${durStr} ref:${ref}]`);
                    break;
                }
                case 'video': {
                    const file = seg.data?.file || seg.data?.url || '';
                    const url = seg.data?.url;
                    let name = seg.data?.name || seg.data?.file_name || '';
                    if (!name && typeof file === 'string') {
                        const rawName = file.split('/').pop()?.split('?')[0] || '';
                        if (rawName && rawName.includes('.'))
                            name = rawName;
                    }
                    const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                    const ext = (extMatch ? extMatch[1] : seg.data?.ext || 'mp4').toLowerCase();
                    const displayLabel = name || `视频.${ext}`;
                    const ref = mediaRefStore.saveVideo({
                        file,
                        url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                        name: displayLabel,
                        ext,
                        fileSize: Number(seg.data?.file_size || seg.data?.size || 0) || undefined,
                        groupId: event.group_id,
                        senderId: event.user_id,
                        messageId: event.message_id,
                    });
                    parts.push(`[视频:${displayLabel} ref:${ref}]`);
                    break;
                }
                case 'file': {
                    const name = seg.data?.name || seg.data?.file_name || '';
                    const file = seg.data?.file || '';
                    const fileId = seg.data?.file_id || seg.data?.id || '';
                    const url = seg.data?.url;
                    const size = Number(seg.data?.file_size || seg.data?.size || 0) || undefined;
                    const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                    const ext = (extMatch ? extMatch[1] : 'file').toLowerCase();
                    const displayLabel = name || (typeof file === 'string' ? file.split('/').pop()?.split('?')[0] : '') || `文件.${ext}`;
                    const sizeStr = size ? ` (${(size / 1024 / 1024).toFixed(1)}MB)` : '';
                    const ref = mediaRefStore.saveFile({
                        file,
                        fileId,
                        url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                        name: displayLabel,
                        ext,
                        fileSize: size,
                        groupId: event.group_id,
                        senderId: event.user_id,
                        messageId: event.message_id,
                    });
                    parts.push(`[文件:${displayLabel}${sizeStr} ref:${ref}]`);
                    break;
                }
                case 'json': {
                    const raw = seg.data?.data;
                    const fwdId = extractForwardIdFromRaw(raw);
                    if (fwdId) {
                        await handleForwardSegment(fwdId);
                    }
                    else {
                        parts.push(parseJsonCard(raw));
                    }
                    break;
                }
                case 'xml': {
                    const raw = seg.data?.data;
                    const fwdId = extractForwardIdFromRaw(raw);
                    if (fwdId) {
                        await handleForwardSegment(fwdId);
                    }
                    else {
                        parts.push(parseXmlCard(raw));
                    }
                    break;
                }
                case 'forward': {
                    const forwardId = seg.data?.id;
                    await handleForwardSegment(forwardId);
                    break;
                }
                case 'reply': {
                    const rId = seg.data?.id || seg.data?.message_id;
                    if (rId) {
                        replyMsgId = String(rId);
                    }
                    break;
                }
                default: {
                    // Other segments
                    break;
                }
            }
        }
        let text = parts.join('').replace(/\r\n/g, '\n');
        if (!text.trim() && event.raw_message) {
            text = String(event.raw_message).replace(/\r\n/g, '\n');
        }
        // Final check for replyId if segments didn't pick it up
        if (!replyMsgId && event.raw_message) {
            const cqMatch = String(event.raw_message).match(/\[CQ:reply,id=(\d+)\]/);
            if (cqMatch)
                replyMsgId = cqMatch[1];
        }
        return { text, imageRefs, extraRefs, replyMsgId };
    }
    /**
     * Build structured group context according to dual-watermark window rules
     */
    async buildContext(groupId, options = {}, excludeMessageId, onebotClient) {
        const gid = String(groupId);
        const rawList = this.buffers.get(gid) || [];
        const minMessages = options.minMessages ?? 20;
        const minTokens = options.minTokens ?? 2000;
        const maxMessages = options.maxMessages ?? 100;
        const maxTokens = options.maxTokens ?? 10000;
        // Compute total tokens currently in raw buffer
        let rawTotalTokens = 0;
        for (const msg of rawList) {
            rawTotalTokens += msg.tokens;
        }
        // High watermark truncation check:
        // When BOTH maxMessages AND maxTokens thresholds are exceeded, discard oldest items
        if (rawList.length >= maxMessages && rawTotalTokens >= maxTokens) {
            // Find the cutoff point from end to reset back to minimum watermark
            let rewindTokens = 0;
            let rewindCount = 0;
            for (let i = rawList.length - 1; i >= 0; i--) {
                rewindTokens += rawList[i].tokens;
                rewindCount++;
                if (rewindCount >= minMessages && rewindTokens >= minTokens) {
                    break;
                }
            }
            // Drop older messages before the reset point
            const keepIndex = Math.max(0, rawList.length - rewindCount);
            if (keepIndex > 0) {
                const removed = rawList.splice(0, keepIndex);
                for (const m of removed) {
                    this.unpinMessageRefs(m);
                }
            }
        }
        let list = rawList;
        let includesCurrentMessage = false;
        if (excludeMessageId !== undefined) {
            const exId = String(excludeMessageId);
            const filtered = rawList.filter((m) => String(m.messageId) !== exId && m.dedupeKey !== `id:${exId}`);
            // 兜底：若排除本轮消息后流水为空（机器人在本群重启后的首次触发、或本群只有这一条），
            // 则保留本轮消息——否则 <group_messages> 整块缺失，模型完全看不到群聊上下文。
            if (filtered.length === 0 && rawList.length > 0) {
                list = rawList;
                includesCurrentMessage = true;
            }
            else {
                list = filtered;
            }
        }
        // Compute total tokens of candidate list for model
        let totalTokens = 0;
        for (const msg of list) {
            totalTokens += msg.tokens;
        }
        // 若当前没有任何消息，直接返回空
        if (list.length === 0) {
            return null;
        }
        // 在达到高水位阈值前，整段 list 即为上下文切片（从第 1 条起纯末尾追加，张三永远是 1、李四永远是 2）
        const effectiveSlice = list;
        // Prefetch missing member metadata (title, level) in parallel
        if (onebotClient && effectiveSlice.length > 0) {
            const uniqueUids = Array.from(new Set(effectiveSlice.map((m) => m.userId)));
            await Promise.all(uniqueUids.map((uid) => this.fetchMemberMeta(groupId, uid, onebotClient)));
        }
        // 1. Build member roster dictionary
        const config = getConfig();
        const effectiveMasters = Array.isArray(options.masterUsers) && options.masterUsers.length > 0
            ? options.masterUsers
            : (config?.management?.masterUsers || []);
        const masterUsers = new Set(effectiveMasters.map(String));
        const botUin = String(config?.onebot?.botUin || '');
        // Sanitize speaker name and strip fake system badges
        const getSafeSpeakerName = (card, nickname, userId) => {
            const cleanCard = (card || '').replace(/[\s\u3000]+/g, ' ').trim();
            const cleanNick = (nickname || '').replace(/[\s\u3000]+/g, ' ').trim();
            let raw = cleanCard !== '' ? cleanCard : cleanNick;
            if (!raw) {
                return userId ? `QQ ${userId}` : '群友';
            }
            const stripped = raw
                .replace(/\r\n|\r|\n/g, ' ')
                .replace(/\[(主人|群主|群管|群主\/主人|群管\/主人|机器人|Admin|Bot)\]/gi, '')
                .trim();
            return stripped || (userId ? `QQ ${userId}` : '群友');
        };
        const memberMap = new Map();
        const registerMember = (m, isAuthoritative = true) => {
            const uidStr = String(m.userId);
            if (!uidStr || uidStr === 'unknown')
                return;
            const isMaster = masterUsers.has(uidStr);
            const isBot = uidStr === botUin || m.role === 'bot';
            let roleBadge = '';
            let roleTitle = '';
            if (isBot) {
                roleBadge = '[机器人]';
                roleTitle = '机器人';
            }
            else if (isMaster) {
                if (m.role === 'owner') {
                    roleBadge = '[群主/主人]';
                    roleTitle = '群主/主人';
                }
                else if (m.role === 'admin') {
                    roleBadge = '[群管/主人]';
                    roleTitle = '群管/主人';
                }
                else {
                    roleBadge = '[主人]';
                    roleTitle = '主人';
                }
            }
            else if (m.role === 'owner') {
                roleBadge = '[群主]';
                roleTitle = '群主';
            }
            else if (m.role === 'admin') {
                roleBadge = '[群管]';
                roleTitle = '群管';
            }
            const meta = this.getCachedMemberMeta(gid, uidStr);
            const resolvedCard = isAuthoritative
                ? (m.card || undefined)
                : (meta?.cardFetched ? (meta.card || undefined) : (m.card || undefined));
            const resolvedNickname = m.nickname || (meta?.cardFetched ? meta.nickname : '') || '';
            const displayName = getSafeSpeakerName(resolvedCard, resolvedNickname, m.userId);
            if (!memberMap.has(uidStr)) {
                memberMap.set(uidStr, {
                    userId: uidStr,
                    displayName,
                    card: resolvedCard,
                    nickname: resolvedNickname,
                    roleBadge,
                    roleTitle,
                    title: meta?.title || m.title,
                    level: meta?.level || m.level,
                    age: meta?.age ?? m?.age,
                    sex: meta?.sex ?? m?.sex,
                });
            }
            else {
                const existing = memberMap.get(uidStr);
                // 按时间顺序以最新消息为准（含清空群名片为 undefined 的情形，避免历史旧名片反覆写）
                if (isAuthoritative) {
                    existing.card = resolvedCard;
                    if (resolvedNickname)
                        existing.nickname = resolvedNickname;
                    existing.displayName = getSafeSpeakerName(existing.card, existing.nickname, uidStr);
                }
                else if (meta?.cardFetched) {
                    existing.card = meta.card || undefined;
                    if (meta.nickname)
                        existing.nickname = meta.nickname;
                    existing.displayName = getSafeSpeakerName(existing.card, existing.nickname, uidStr);
                }
                else {
                    if (!existing.nickname && resolvedNickname)
                        existing.nickname = resolvedNickname;
                }
                if (roleBadge) {
                    existing.roleBadge = roleBadge;
                    existing.roleTitle = roleTitle;
                }
                if (meta?.title)
                    existing.title = meta.title;
                else if (!existing.title && m.title)
                    existing.title = m.title;
                if (meta?.level)
                    existing.level = meta.level;
                else if (!existing.level && m.level)
                    existing.level = m.level;
                if (meta?.age !== undefined)
                    existing.age = meta.age;
                if (meta?.sex !== undefined)
                    existing.sex = meta.sex;
            }
        };
        // 先按时间从旧到新登记流水成员，确保花名册反映每个人在窗口内的最新名片
        for (const msg of effectiveSlice) {
            const hasIdentity = Boolean(msg.nickname || msg.card);
            registerMember(msg, hasIdentity);
        }
        // 最后登记本轮发言者，确保其最新名片（含刚清空名片的情况）优先级最高
        if (options.currentSender) {
            const curMeta = this.getCachedMemberMeta(gid, options.currentSender.userId);
            registerMember({
                ...options.currentSender,
                card: curMeta?.cardFetched ? (curMeta.card || undefined) : options.currentSender.card,
                nickname: (curMeta?.cardFetched && curMeta.nickname) ? curMeta.nickname : options.currentSender.nickname,
            }, true);
        }
        if (memberMap.size === 0 && effectiveSlice.length === 0) {
            return null;
        }
        const memberLines = [];
        for (const m of memberMap.values()) {
            const cardStr = m.card !== undefined && m.card !== null && m.card !== '' ? quoteStr(m.card) : '(无)';
            const nickStr = quoteStr(m.nickname || '');
            const details = [];
            details.push(`QQ: ${m.userId}`);
            if (m.roleTitle)
                details.push(`角色: ${m.roleTitle}`);
            if (m.title)
                details.push(`头衔: ${quoteStr(m.title)}`);
            if (m.level)
                details.push(`等级: Lv.${m.level}`);
            if (m.age !== undefined && m.age !== null)
                details.push(`年龄: ${m.age}岁`);
            if (m.sex && m.sex !== 'unknown') {
                const sexText = m.sex === 'male' ? '男' : m.sex === 'female' ? '女' : m.sex;
                details.push(`性别: ${sexText}`);
            }
            let line = `- 群名片: ${cardStr}, QQ昵称: ${nickStr} (${details.join(', ')})`;
            if (typeof options.transformRosterItem === 'function') {
                try {
                    line = options.transformRosterItem(m, line) || line;
                }
                catch (e) {
                    console.warn('[GroupHistoryBuffer] transformRosterItem error:', e.message);
                }
            }
            memberLines.push(line);
        }
        // 2. Build concise message stream with verified badges and index/id
        const messageLines = [];
        const recentImageRefs = [];
        // 普通对话不展示流动序号，仅保留时间；伪人模式保留 [#N] 以便短引用
        const includeSeqIndex = options.includeSeqIndex === undefined ? true : Boolean(options.includeSeqIndex);
        // 统计展示名称首次归属，按时间顺序仅对后出现的同名不同人加注 QQ 消歧，避免回溯改写历史行破坏 Prompt Cache
        const seenSpeakerNames = new Map();
        // 顺序追踪每个群友上一次在流水中出现时的群名片，仅在改名片后的首次发言行附注，绝不回改历史行
        const lastSeenCardByUser = new Map();
        const ephemeralList = [];
        for (let idx = 0; idx < effectiveSlice.length; idx++) {
            const msg = effectiveSlice[idx];
            if (typeof options.filterFlow === 'function') {
                try {
                    if (!options.filterFlow(msg))
                        continue;
                }
                catch { }
            }
            const userMeta = memberMap.get(msg.userId);
            let speakerName = getSafeSpeakerName(msg.card, msg.nickname, msg.userId);
            if (msg.userId && !speakerName.startsWith('QQ ')) {
                const firstUid = seenSpeakerNames.get(speakerName);
                if (!firstUid) {
                    seenSpeakerNames.set(speakerName, msg.userId);
                }
                else if (firstUid !== msg.userId) {
                    speakerName = `${speakerName}(${msg.userId})`;
                }
            }
            const badgeStr = userMeta?.roleBadge ? ` ${userMeta.roleBadge}` : '';
            let cardChangeNote = '';
            const isTrackableMember = Boolean(msg.userId) &&
                msg.userId !== 'bot' &&
                msg.userId !== 'action' &&
                msg.userId !== botUin &&
                msg.role !== 'bot' &&
                Boolean(msg.nickname || msg.card);
            if (isTrackableMember) {
                const normCard = normalizeCardText(msg.card);
                if (lastSeenCardByUser.has(msg.userId)) {
                    const prevCard = lastSeenCardByUser.get(msg.userId);
                    if (prevCard !== normCard) {
                        cardChangeNote = formatCardChangeNote(prevCard, normCard);
                    }
                }
                lastSeenCardByUser.set(msg.userId, normCard);
            }
            const seq = idx + 1;
            ephemeralList.push({
                seq,
                messageId: msg.messageId,
                userId: msg.userId,
                rawTime: msg.rawTime,
                timeStr: msg.timeStr,
                nickname: msg.nickname,
                card: msg.card,
                role: msg.role,
                text: msg.text,
                imageRefs: msg.imageRefs,
            });
            if (msg.imageRefs && msg.imageRefs.length > 0) {
                for (const ref of msg.imageRefs) {
                    if (!recentImageRefs.includes(ref)) {
                        recentImageRefs.push(ref);
                    }
                }
            }
            // 检查当前消息是否引用了其他消息
            let replyPrefixStr = '';
            if (msg.replyMsgId) {
                const targetIdx = effectiveSlice.findIndex(m => String(m.messageId) === String(msg.replyMsgId));
                if (targetIdx >= 0) {
                    const targetSeq = targetIdx + 1;
                    const targetMsg = effectiveSlice[targetIdx];
                    const targetName = getSafeSpeakerName(targetMsg.card, targetMsg.nickname, targetMsg.userId);
                    replyPrefixStr = `(回复 #${targetSeq} @${targetName}) `;
                }
                else if (msg.quotedPrefix) {
                    replyPrefixStr = `${msg.quotedPrefix} `;
                }
            }
            else if (msg.quotedPrefix) {
                replyPrefixStr = `${msg.quotedPrefix} `;
            }
            // Keep single line per message, escaping inner linebreaks if necessary
            const inlineText = msg.text.replace(/\r\n|\r|\n/g, ' ');
            const seqPrefix = includeSeqIndex ? `#${seq} ` : '';
            let formattedMsgLine = `[${seqPrefix}${msg.timeStr}] ${speakerName}${badgeStr}${cardChangeNote}: ${replyPrefixStr}${inlineText}`;
            if (typeof options.transformFlowItem === 'function') {
                try {
                    formattedMsgLine = options.transformFlowItem(msg, formattedMsgLine) || formattedMsgLine;
                }
                catch { }
            }
            messageLines.push(formattedMsgLine);
        }
        if (ephemeralList.length > 0) {
            groupMessageRefStore.registerTurn(groupId, ephemeralList);
        }
        const membersBlock = memberLines.length > 0 ? `<chat_members>\n${memberLines.join('\n')}\n</chat_members>` : null;
        const messagesBlock = messageLines.length > 0 ? `<group_messages>\n${messageLines.join('\n')}\n</group_messages>` : null;
        if (!membersBlock && !messagesBlock) {
            return null;
        }
        const fullParts = [];
        if (messagesBlock)
            fullParts.push(messagesBlock);
        if (membersBlock)
            fullParts.push(membersBlock);
        let currentSenderCardChangeNote = undefined;
        if (!includesCurrentMessage && options.currentSender?.userId) {
            const curUid = String(options.currentSender.userId);
            if (lastSeenCardByUser.has(curUid)) {
                const curMeta = this.getCachedMemberMeta(gid, curUid);
                const curCardRaw = curMeta?.cardFetched ? curMeta.card : options.currentSender.card;
                const note = formatCardChangeNote(lastSeenCardByUser.get(curUid), normalizeCardText(curCardRaw));
                if (note)
                    currentSenderCardChangeNote = note;
            }
        }
        return {
            membersBlock,
            messagesBlock,
            recentImageRefs,
            fullText: fullParts.join('\n\n'),
            messageCount: effectiveSlice.length,
            estimatedTokens: totalTokens,
            includesCurrentMessage,
            currentSenderCardChangeNote,
        };
    }
    /**
     * Append Bot's own response to group buffer so future turns have full conversational context
     */
    recordBotMessage(groupId, data) {
        if (!data.text?.trim())
            return;
        const gid = String(groupId);
        const date = new Date();
        const timeStr = new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(date);
        const tokens = estimateTokens(data.text);
        const buffered = {
            messageId: data.messageId || Date.now(),
            rawTime: Math.floor(Date.now() / 1000),
            timeStr,
            userId: String(data.botUin || 'bot'),
            nickname: data.name || 'Bot',
            card: data.name || 'Bot',
            role: 'bot',
            text: data.text.trim(),
            tokens,
        };
        let list = this.buffers.get(gid);
        if (!list) {
            list = [];
            this.buffers.set(gid, list);
        }
        // 去重：若 2 秒内已由出站拦截自动记录了纯图片占位符，且工具随后手动补记了带自有 ref 的图片占位符，则就地替换避免重复
        const singleImgRe = /^\[图片 ref:img_[a-zA-Z0-9_]+\]$/;
        const last = list[list.length - 1];
        if (last &&
            last.role === 'bot' &&
            Math.abs(buffered.rawTime - last.rawTime) <= 2 &&
            singleImgRe.test(last.text) &&
            singleImgRe.test(buffered.text)) {
            this.unpinMessageRefs(last);
            last.text = buffered.text;
            last.tokens = buffered.tokens;
            if (data.name) {
                last.nickname = data.name;
                last.card = data.name;
            }
            this.pinMessageRefs(last);
            this.schedulePersist(gid);
            return;
        }
        list.push(buffered);
        this.pinMessageRefs(buffered);
        if (list.length > this.hardCapacity) {
            const removed = list.splice(0, list.length - this.hardCapacity);
            for (const m of removed) {
                this.unpinMessageRefs(m);
            }
        }
        this.schedulePersist(gid);
    }
    /**
     * 统一拦截并登记 Bot 经由适配器发出的群聊媒体消息（语音/视频/文件/图片），
     * 自动写入 mediaRefStore 并在群聊流水中追加占位记录，避免各工具漏记上下文。
     */
    recordBotOutboundMedia(groupId, data) {
        const rawSegs = data?.segments;
        const segList = [];
        if (Array.isArray(rawSegs)) {
            segList.push(...rawSegs);
        }
        else if (typeof rawSegs === 'string' && rawSegs.includes('[CQ:')) {
            const cqRe = /\[CQ:(record|video|image|file),([^\]]+)\]/g;
            let m;
            while ((m = cqRe.exec(rawSegs)) !== null) {
                const segData = {};
                for (const pair of m[2].split(',')) {
                    const eqIdx = pair.indexOf('=');
                    if (eqIdx > 0) {
                        segData[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
                    }
                }
                segList.push({ type: m[1], data: segData });
            }
        }
        if (segList.length === 0)
            return [];
        const gid = String(groupId);
        const botUin = data.botUin || 'bot';
        const messageId = data.messageId;
        const placeholders = [];
        const refs = [];
        for (const seg of segList) {
            if (!seg || typeof seg !== 'object')
                continue;
            const segType = seg.type;
            const d = seg.data || {};
            const rawFile = typeof d.file === 'string' ? d.file.trim() : '';
            const rawUrl = typeof d.url === 'string' ? d.url.trim() : '';
            const httpUrl = rawUrl || (rawFile.startsWith('http://') || rawFile.startsWith('https://') ? rawFile : undefined);
            if (segType === 'record' && (rawFile || httpUrl)) {
                const ref = mediaRefStore.saveVoice({
                    file: rawFile || undefined,
                    url: httpUrl,
                    groupId: gid,
                    senderId: botUin,
                    messageId,
                });
                refs.push(ref);
                placeholders.push(`[语音 ref:${ref}]`);
            }
            else if (segType === 'video' && (rawFile || httpUrl)) {
                const ref = mediaRefStore.saveVideo({
                    file: rawFile || undefined,
                    url: httpUrl,
                    name: typeof d.name === 'string' ? d.name : undefined,
                    groupId: gid,
                    senderId: botUin,
                    messageId,
                });
                refs.push(ref);
                placeholders.push(`[视频 ref:${ref}]`);
            }
            else if (segType === 'file' && (rawFile || httpUrl)) {
                const fileName = typeof d.name === 'string' && d.name.trim() ? d.name.trim() : '文件';
                const ref = mediaRefStore.saveFile({
                    file: rawFile || undefined,
                    url: httpUrl,
                    name: fileName,
                    groupId: gid,
                    senderId: botUin,
                    messageId,
                });
                refs.push(ref);
                placeholders.push(`[文件:${fileName} ref:${ref}]`);
            }
            else if (segType === 'image' && (rawFile || httpUrl)) {
                let base64;
                let mimeType;
                if (rawFile.startsWith('base64://')) {
                    base64 = rawFile.slice('base64://'.length);
                }
                else {
                    const dm = rawFile.match(/^data:(image\/[^;]+);base64,(.+)$/i);
                    if (dm) {
                        mimeType = dm[1];
                        base64 = dm[2];
                    }
                }
                const ref = mediaRefStore.saveImage({
                    file: base64 ? undefined : (rawFile || undefined),
                    url: httpUrl,
                    base64,
                    mimeType,
                    groupId: gid,
                    senderId: botUin,
                    messageId,
                });
                refs.push(ref);
                placeholders.push(`[图片 ref:${ref}]`);
            }
        }
        if (placeholders.length > 0) {
            this.recordBotMessage(gid, {
                botUin,
                name: data.name || 'Bot',
                text: placeholders.join(' '),
                messageId,
            });
        }
        return refs;
    }
    /**
     * Append custom/action message (e.g. poke, system notice, plugin action) to group buffer
     */
    recordCustomMessage(groupId, data) {
        if (!data.text?.trim())
            return undefined;
        const gid = String(groupId);
        const uidStr = String(data.userId || 'action');
        let list = this.buffers.get(gid);
        if (!list) {
            list = [];
            this.buffers.set(gid, list);
        }
        const msgId = data.messageId ?? `custom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const dedupeKey = `id:${String(msgId)}`;
        if (list.some((m) => m.dedupeKey === dedupeKey || String(m.messageId) === String(msgId))) {
            return msgId;
        }
        // 若调用方未带昵称/名片（例如戳一戳 notice 事件），自动从缓存或该群近期流水补齐
        let resolvedNickname = data.nickname || '';
        let resolvedCard = data.card || undefined;
        if (!resolvedNickname && !resolvedCard && uidStr !== 'action' && uidStr !== 'bot') {
            const cached = this.getCachedMemberMeta(gid, uidStr);
            if (cached) {
                resolvedNickname = cached.nickname || '';
                resolvedCard = cached.card || undefined;
            }
            if (!resolvedNickname && !resolvedCard) {
                for (let i = list.length - 1; i >= 0; i--) {
                    if (list[i].userId === uidStr && (list[i].nickname || list[i].card)) {
                        resolvedNickname = list[i].nickname || '';
                        resolvedCard = list[i].card || undefined;
                        break;
                    }
                }
            }
        }
        const date = data.time ? new Date(data.time * 1000) : new Date();
        const timeStr = new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(date);
        const tokens = estimateTokens(data.text);
        const buffered = {
            messageId: msgId,
            dedupeKey,
            rawTime: data.time || Math.floor(Date.now() / 1000),
            timeStr,
            userId: uidStr,
            nickname: resolvedNickname,
            card: resolvedCard,
            role: data.role || 'member',
            text: data.text.trim(),
            tokens,
        };
        list.push(buffered);
        this.pinMessageRefs(buffered);
        if (list.length > this.hardCapacity) {
            const removed = list.splice(0, list.length - this.hardCapacity);
            for (const m of removed) {
                this.unpinMessageRefs(m);
            }
        }
        this.schedulePersist(gid);
        return msgId;
    }
    /**
     * Get recent image refs from group history (chronological order)
     */
    getRecentImageRefs(groupId, maxCount = 3, excludeMessageId) {
        const list = this.buffers.get(String(groupId));
        if (!list || list.length === 0 || maxCount <= 0)
            return [];
        const validList = excludeMessageId !== undefined
            ? list.filter(m => String(m.messageId) !== String(excludeMessageId))
            : list;
        const collected = [];
        // Scan backwards from newest to oldest
        for (let i = validList.length - 1; i >= 0; i--) {
            const msg = validList[i];
            if (msg.imageRefs && msg.imageRefs.length > 0) {
                // Collect images from the message (reverse within message as well)
                for (let j = msg.imageRefs.length - 1; j >= 0; j--) {
                    collected.push(msg.imageRefs[j]);
                    if (collected.length >= maxCount)
                        break;
                }
            }
            if (collected.length >= maxCount)
                break;
        }
        // Return in chronological order so earlier images appear before later images
        return collected.reverse();
    }
    /**
     * Get buffer length for a group
     */
    getBufferCount(groupId) {
        return this.buffers.get(String(groupId))?.length || 0;
    }
    /**
     * 获取指定群近期的结构化聊天流水列表
     */
    getRecentMessages(groupId, limit = 30) {
        const list = this.buffers.get(String(groupId)) || [];
        return list.slice(-limit);
    }
    /**
     * 获取指定群近期排版格式化好的聊天流水文本
     */
    getFormattedHistory(groupId, limit = 30) {
        const list = this.getRecentMessages(groupId, limit);
        if (list.length === 0)
            return '';
        return list
            .map((m) => {
            const name = m.card || m.nickname || String(m.userId);
            const titlePart = m.title ? `[${m.title}] ` : '';
            const timePart = m.timeStr ? `[${m.timeStr}] ` : '';
            return `${timePart}${titlePart}${name}(${m.userId}): ${m.text}`;
        })
            .join('\n');
    }
    /**
     * Clear buffer for a group
     */
    clear(groupId) {
        const gid = String(groupId);
        const list = this.buffers.get(gid);
        if (list) {
            for (const m of list) {
                this.unpinMessageRefs(m);
            }
        }
        this.buffers.delete(gid);
        this.dirtyGroups.delete(gid);
        try {
            fs.rmSync(this.getGroupFilePath(gid), { force: true });
        }
        catch { }
        groupMessageRefStore.clear(groupId);
    }
    /**
     * Clear all group message buffers
     */
    clearAll() {
        for (const list of this.buffers.values()) {
            for (const m of list) {
                this.unpinMessageRefs(m);
            }
        }
        this.buffers.clear();
        this.dirtyGroups.clear();
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = null;
        }
        try {
            if (fs.existsSync(this.persistDir)) {
                for (const file of fs.readdirSync(this.persistDir)) {
                    if (file.endsWith('.json')) {
                        fs.rmSync(path.join(this.persistDir, file), { force: true });
                    }
                }
            }
        }
        catch { }
        groupMessageRefStore.clearAll();
    }
}
export const groupHistoryBuffer = new GroupHistoryBuffer();
