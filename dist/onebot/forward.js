import { getConfig } from '../config.js';
import { parseJsonCard, parseXmlCard } from '../context/cardParser.js';
import { mediaRefStore } from './refStore.js';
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
export function extractForwardIdFromRaw(raw) {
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
export function parseForwardNodeToText(node, meta, window) {
    node = (node?.type === 'node' ? node.data : node) || {};
    const uid = node.sender?.user_id || node.user_id || node.sender?.uin || node.uin;
    const rawName = String(node.sender?.card || node.sender?.nickname || node.nickname || '').replace(/[\s\u3000]+/g, ' ').trim();
    let senderName = rawName;
    if (!senderName) {
        senderName = uid ? `QQ ${uid}` : '群友';
    }
    const rawMsg = typeof node === 'string' ? node : node.message ?? node.content ?? node.raw_message ?? '';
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
    // Media-heavy nodes may span many pages. Resolve only visible refs so later
    // attachments cannot evict earlier ones from the bounded store before delivery.
    const pending = new Map();
    function deferRef(prefix, save) {
        const marker = prefix + '_00000000';
        pending.set(parts.length, { marker, save });
        return marker;
    }
    for (const item of segments) {
        if (!item)
            continue;
        const seg = typeof item === 'string' ? { type: 'text', data: { text: item } }
            : item.data && typeof item.data === 'object' ? item : { type: item.type, data: item };
        switch (seg.type) {
            case 'text': {
                const txt = typeof seg.data?.text === 'string' ? seg.data.text : '';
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
                const ref = deferRef('img', () => mediaRefStore.saveImage({
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    file: typeof file === 'string' ? file : undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                }));
                parts.push(`[图片 ref:${ref}]`);
                break;
            }
            case 'video': {
                const file = seg.data?.file || seg.data?.url || '';
                const url = seg.data?.url;
                let name = seg.data?.name || seg.data?.file_name || '';
                if (!name && typeof file === 'string') {
                    const rawName = file.split('/').pop()?.split('?')[0] || '';
                    if (rawName && rawName.includes('.') && !file.startsWith('base64://'))
                        name = rawName;
                }
                const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                const ext = String(extMatch ? extMatch[1] : seg.data?.ext || 'mp4').toLowerCase();
                const displayLabel = String(name || `视频.${ext}`).slice(0, 100);
                const ref = deferRef('vid', () => mediaRefStore.saveVideo({
                    file: typeof file === 'string' ? file : undefined,
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    name: displayLabel,
                    ext,
                    fileSize: Number(seg.data?.file_size || seg.data?.size || 0) || undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                }));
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
                const displayLabel = String(name || (typeof file === 'string' && !file.startsWith('base64://') ? file.split('/').pop()?.split('?')[0] : '') || `文件.${ext}`).slice(0, 100);
                const sizeStr = size ? ` (${(size / 1024 / 1024).toFixed(1)}MB)` : '';
                const ref = deferRef('file', () => mediaRefStore.saveFile({
                    file: typeof file === 'string' ? file : undefined,
                    fileId: typeof fileId === 'string' ? fileId : undefined,
                    url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                    name: displayLabel,
                    ext,
                    fileSize: size,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                }));
                parts.push(`[文件:${displayLabel}${sizeStr} ref:${ref}]`);
                break;
            }
            case 'voice':
            case 'record': {
                const duration = Number(seg.data?.duration || seg.data?.seconds || 0);
                const file = seg.data?.file || seg.data?.url;
                const ref = deferRef('voice', () => mediaRefStore.saveVoice({
                    file: typeof file === 'string' ? file : undefined,
                    url: typeof seg.data?.url === 'string' && seg.data.url.startsWith('http') ? seg.data.url : undefined,
                    duration: duration || undefined,
                    groupId: meta?.groupId,
                    senderId: uid,
                    messageId: meta?.messageId,
                }));
                const durStr = duration > 0 ? ` ${duration}秒` : '';
                parts.push(`[语音${durStr} ref:${ref}]`);
                break;
            }
            case 'forward':
            case 'json':
            case 'xml': {
                const raw = seg.data?.data;
                const nestedFwdId = seg.type === 'forward' ? seg.data?.id : extractForwardIdFromRaw(raw);
                if (nestedFwdId) {
                    const ref = deferRef('fwd', () => mediaRefStore.saveForward({
                        forwardId: String(nestedFwdId),
                        groupId: meta?.groupId,
                        peerId: meta?.peerId,
                        senderId: uid,
                        messageId: meta?.messageId,
                    }));
                    parts.push('[合并转发 ref:' + ref + ']');
                }
                else {
                    parts.push(seg.type === 'json' ? parseJsonCard(raw) : seg.type === 'xml' ? parseXmlCard(raw) : '[合并转发]');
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
    let text = '';
    for (let i = 0; i < parts.length; i++) {
        let part = String(parts[i]).replace(/\r\n/g, '\n');
        if (!text)
            part = part.trimStart();
        const attachment = pending.get(i);
        if (attachment && (!window || (text.length < window.offset + window.length &&
            text.length + part.length > window.offset))) {
            const ref = attachment.save();
            mediaRefs.push(ref);
            if (ref.startsWith('img_'))
                imageRefs.push(ref);
            part = part.replace('ref:' + attachment.marker + ']', 'ref:' + ref + ']');
        }
        text += part;
    }
    text = text.trimEnd();
    if (!text && typeof rawMsg === 'string') {
        text = rawMsg.trim();
    }
    return { senderName, text: text || '[空消息]', imageRefs, mediaRefs };
}
export async function fetchForwardNodes(client, id) {
    if (!id || !client)
        return;
    try {
        const raw = typeof client.getForwardMsg === 'function'
            ? await client.getForwardMsg(id)
            : await client.callAction('get_forward_msg', { id });
        const nodes = raw?.data?.messages ?? raw?.messages ?? raw?.data ?? raw;
        if (Array.isArray(nodes))
            return nodes;
    }
    catch { /* Protocol errors must not expose the remote ID or response. */ }
}
// Leave a complete media marker for the next page. Never split a UTF-16 pair.
export function forwardChunk(text, length) {
    if (text.length <= length)
        return text;
    let head = text.slice(0, Math.max(0, length));
    if (/[\uD800-\uDBFF]$/.test(head))
        head = head.slice(0, -1);
    const bracket = head.lastIndexOf('[');
    if (bracket >= 0 && /^\[[^\]\n]{0,256} ref:\w+\]/.test(text.slice(bracket, bracket + 300)) &&
        !head.slice(bracket).includes(']'))
        head = head.slice(0, bracket);
    return head;
}
const previews = new WeakMap();
/** Reuse a single preview for recording and converting the same incoming event. */
export function resolveForwardMessage(id, client, meta, event) {
    if (!id || getConfig().groupContext?.enableForwardParse === false) {
        return Promise.resolve({ text: ' [合并转发] ', refs: [] });
    }
    const key = JSON.stringify([meta.groupId, meta.groupId ? undefined : meta.peerId, meta.messageId, String(id)]);
    if (!event)
        return previewForward(String(id), client, meta);
    let cache = previews.get(event);
    if (!cache) {
        cache = new Map();
        previews.set(event, cache);
    }
    if (!cache.has(key))
        cache.set(key, previewForward(String(id), client, meta));
    return cache.get(key);
}
async function previewForward(id, client, meta) {
    const nodes = await fetchForwardNodes(client, id);
    const limit = Math.min(50, Math.max(1, Math.floor(Number(getConfig().groupContext?.maxForwardMessages) || 10)));
    const previewMessages = [];
    const refs = [];
    let remaining = 1500;
    let shortened = false;
    for (const node of nodes?.slice(0, limit) || []) {
        if (remaining < 60)
            break;
        const parsed = parseForwardNodeToText(node, meta, { offset: 0, length: 200 });
        const senderName = forwardChunk(parsed.senderName, 40);
        const full = parsed.text.replace(/[\r\n]/g, ' ');
        const head = forwardChunk(full, Math.min(200, remaining - senderName.length - 5));
        const text = head === full ? head : head + '…';
        if (head !== full)
            shortened = true;
        remaining -= senderName.length + text.length + 4;
        previewMessages.push({ senderName, text });
        refs.push(...parsed.mediaRefs.filter(ref => text.includes('ref:' + ref)));
    }
    const summary = previewMessages.map(p => p.senderName + ': ' + p.text).join('；');
    const ref = mediaRefStore.saveForward({
        ...meta, forwardId: id, messagesCount: nodes?.length, summary, previewMessages,
    });
    const count = nodes ? '共' + nodes.length + '条' : '预览不可用';
    const more = shortened || (nodes && nodes.length > previewMessages.length) ? '，预览已截断' : '';
    const text = ' [合并转发 ref:' + ref + ' ' + count + more + ']' + (summary ? '「' + summary + '」' : '') + ' ';
    return { text, refs: [ref, ...refs] };
}
