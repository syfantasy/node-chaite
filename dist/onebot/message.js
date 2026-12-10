import { spawnSync } from 'child_process';
import { mediaRefStore, fetchRawImageBuffer } from './refStore.js';
import { parseForwardNodeToText, parseCqMessageToSegments } from '../context/groupHistoryBuffer.js';
import { getConfig } from '../config.js';
import { compressImageBuffer } from '../core/utils/imageCompressor.js';
export function detectSupportedImageMime(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4)
        return '';
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
        return 'image/jpeg';
    if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG')
        return 'image/png';
    const head = buffer.toString('ascii', 0, Math.min(buffer.length, 12));
    if (head.startsWith('GIF87a') || head.startsWith('GIF89a'))
        return 'image/gif';
    if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP')
        return 'image/webp';
    return '';
}
/**
 * Extract the first frame of an animated GIF without any external dependencies.
 * Slices the GIF stream right after the first image data block and appends a trailer byte (0x3B).
 * Produces a fully valid static GIF containing the exact first frame with original palette.
 */
export function extractFirstFrameFromGif(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 13)
        return null;
    const header = buffer.toString('ascii', 0, 6);
    if (header !== 'GIF87a' && header !== 'GIF89a')
        return null;
    try {
        let pos = 13; // Header (6) + Logical Screen Descriptor (7)
        const packed = buffer[10];
        const hasGct = (packed & 0x80) !== 0;
        if (hasGct) {
            const gctSize = 3 * (1 << ((packed & 0x07) + 1));
            pos += gctSize;
        }
        let firstFrameEnd = -1;
        while (pos < buffer.length) {
            const blockType = buffer[pos];
            if (blockType === 0x3b) {
                break;
            }
            else if (blockType === 0x21) {
                pos++; // skip 0x21
                pos++; // skip extension type
                while (pos < buffer.length) {
                    const blockSize = buffer[pos++];
                    if (blockSize === 0)
                        break;
                    pos += blockSize;
                }
            }
            else if (blockType === 0x2c) {
                pos++; // skip 0x2C
                pos += 8; // skip Left (2), Top (2), Width (2), Height (2)
                const imgPacked = buffer[pos++];
                const hasLct = (imgPacked & 0x80) !== 0;
                if (hasLct) {
                    const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
                    pos += lctSize;
                }
                pos++; // skip LZW minimum code size
                while (pos < buffer.length) {
                    const blockSize = buffer[pos++];
                    if (blockSize === 0)
                        break;
                    pos += blockSize;
                }
                firstFrameEnd = pos;
                break;
            }
            else {
                break;
            }
        }
        if (firstFrameEnd > 0 && firstFrameEnd <= buffer.length) {
            return Buffer.concat([
                buffer.subarray(0, firstFrameEnd),
                Buffer.from([0x3b]),
            ]);
        }
    }
    catch { }
    return null;
}
/**
 * Try compressing an animated GIF while preserving motion using gifsicle.
 * - Stage 1: gifsicle lossy + resize fit 360x360
 * - Stage 2: frame skipping if still oversized
 * Returns compressed Buffer if <= maxBytes, or null if failed or still oversized.
 */
export function compressAnimatedGif(buffer, maxBytes = 1.2 * 1024 * 1024) {
    try {
        const res = spawnSync('gifsicle', ['-O3', '--lossy=80', '--resize-fit', '360x360', '--colors', '128'], {
            input: buffer,
            maxBuffer: 25 * 1024 * 1024,
            timeout: 6000,
        });
        if (res.status === 0 && res.stdout && res.stdout.length > 0) {
            if (res.stdout.length <= maxBytes) {
                return res.stdout;
            }
            // If still above maxBytes, try frame-skipping (take every 2nd frame)
            const resSkip = spawnSync('gifsicle', ['-O3', '--lossy=100', '--resize-fit', '300x300', '--colors', '64', '-U', '#0-99/2'], {
                input: res.stdout,
                maxBuffer: 25 * 1024 * 1024,
                timeout: 6000,
            });
            if (resSkip.status === 0 && resSkip.stdout && resSkip.stdout.length > 0 && resSkip.stdout.length <= maxBytes) {
                return resSkip.stdout;
            }
        }
    }
    catch (err) {
        // gifsicle missing or errored
    }
    return null;
}
/**
 * Multi-stage GIF optimization:
 * 1. If buffer <= targetMaxBytes, return original as-is.
 * 2. If > targetMaxBytes, attempt animated GIF compression preserving motion.
 * 3. If compression fails or still oversized, fall back to static 1st frame extraction.
 */
export function optimizeGifBuffer(buffer, targetMaxBytes = 1.2 * 1024 * 1024) {
    if (buffer.length <= targetMaxBytes) {
        return { buffer, method: 'original' };
    }
    // Attempt 1: Compress while keeping animation
    const compressed = compressAnimatedGif(buffer, targetMaxBytes);
    if (compressed && compressed.length <= targetMaxBytes) {
        return { buffer: compressed, method: 'compressed_anim' };
    }
    // Attempt 2: Extract 1st frame
    const frame1 = extractFirstFrameFromGif(buffer);
    if (frame1) {
        return { buffer: frame1, method: 'first_frame' };
    }
    return { buffer, method: 'original' };
}
function getImageDimensions(buffer) {
    const dimensions = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
    switch (detectSupportedImageMime(buffer)) {
        case 'image/png':
            return buffer.length >= 24 && buffer.toString('ascii', 12, 16) === 'IHDR'
                ? dimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20))
                : null;
        case 'image/gif':
            return buffer.length >= 10 ? dimensions(buffer.readUInt16LE(6), buffer.readUInt16LE(8)) : null;
        case 'image/jpeg': {
            let offset = 2;
            while (offset < buffer.length) {
                if (buffer[offset++] !== 0xff)
                    return null;
                while (buffer[offset] === 0xff)
                    offset++;
                if (offset >= buffer.length)
                    return null;
                const marker = buffer[offset++];
                if (marker === 0xd9 || marker === 0xda)
                    return null;
                if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8))
                    continue;
                if (offset + 2 > buffer.length)
                    return null;
                const length = buffer.readUInt16BE(offset);
                if (length < 2 || offset + length > buffer.length)
                    return null;
                if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
                    return length >= 8 ? dimensions(buffer.readUInt16BE(offset + 5), buffer.readUInt16BE(offset + 3)) : null;
                }
                offset += length;
            }
            return null;
        }
        case 'image/webp': {
            for (let offset = 12; offset + 8 <= buffer.length;) {
                const type = buffer.toString('ascii', offset, offset + 4);
                const length = buffer.readUInt32LE(offset + 4);
                const data = offset + 8;
                if (data + length > buffer.length)
                    return null;
                if (type === 'VP8X' && length >= 10)
                    return dimensions(buffer.readUIntLE(data + 4, 3) + 1, buffer.readUIntLE(data + 7, 3) + 1);
                if (type === 'VP8 ' && length >= 10 && buffer.toString('hex', data + 3, data + 6) === '9d012a') {
                    return dimensions(buffer.readUInt16LE(data + 6) & 0x3fff, buffer.readUInt16LE(data + 8) & 0x3fff);
                }
                if (type === 'VP8L' && length >= 5 && buffer[data] === 0x2f) {
                    const bits = buffer.readUInt32LE(data + 1);
                    return dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
                }
                offset = data + length + (length % 2);
            }
            return null;
        }
        default:
            return null;
    }
}
/**
 * 把 QQ 卡片消息（json / xml 段）压成一句可读摘要。
 *
 * 卡片段里没有任何 text 内容，若不处理，转换后的 content 就是空数组，
 * 请求构建阶段会直接抛「OpenAI 请求没有可发送的消息」并被记成 500 错误。
 * 这里至少产出一个占位文本，让模型知道"用户发来了一张卡片"。
 */
function describeCardText(text) {
    const raw = (text || '').trim();
    if (!raw)
        return null;
    if (raw.startsWith('{') || raw.startsWith('[')) {
        try {
            const parsed = JSON.parse(raw);
            const meta = parsed?.meta || {};
            // 只认真正的卡片报文（带 app/view/meta/prompt），避免用户手打的 JSON 被当成卡片
            const looksLikeCard = typeof parsed === 'object' && parsed !== null &&
                ('app' in parsed || 'view' in parsed || 'meta' in parsed || 'prompt' in parsed);
            if (!looksLikeCard)
                return null;
            const candidates = [
                parsed?.desc,
                parsed?.prompt,
                meta?.detail_1?.title,
                meta?.detail?.title,
                meta?.source?.name,
                meta?.news?.title,
                meta?.music?.title,
                meta?.detail_1?.desc,
                meta?.news?.desc,
            ];
            const label = candidates.find((v) => typeof v === 'string' && v.trim());
            return label ? `[卡片消息: ${String(label).trim().slice(0, 80)}]` : '[卡片消息]';
        }
        catch {
            // 非标准 json 卡片，仍按卡片占位，不把原始报文丢给模型
            return '[卡片消息]';
        }
    }
    if (raw.startsWith('<')) {
        const m = raw.match(/<(?:summary|title|brief)[^>]*>([^<]{1,80})<\//i);
        return m ? `[卡片消息: ${m[1].trim()}]` : '[卡片消息]';
    }
    return null;
}
function describeCardSegment(seg) {
    const data = seg?.data ?? {};
    // icqq 的 share 段把字段直接摊在段上（type/title/summary/content），没有 data 包装
    const shareLabel = [seg?.title, seg?.summary, seg?.content, data?.title, data?.summary, data?.content]
        .find((v) => typeof v === 'string' && v.trim());
    if (seg?.type === 'share' && shareLabel) {
        return `[卡片消息: ${String(shareLabel).trim().slice(0, 80)}]`;
    }
    const raw = data?.data ?? data?.xml ?? data?.content ?? '';
    const text = typeof raw === 'string' ? raw : '';
    if (!text)
        return '[卡片消息]';
    return describeCardText(text) ?? '[卡片消息]';
}
/**
 * 提取合并转发 ID（支持 OneBot 原生 forward 段、icqq/QQ XML 卡片以及 JSON 转发卡片）
 */
export function extractForwardIdFromSegment(seg) {
    if (!seg)
        return null;
    if (seg.type === 'forward' && (seg.data?.id || seg.id)) {
        return String(seg.data?.id || seg.id);
    }
    const data = seg.data ?? {};
    const raw = data.data ?? data.xml ?? data.content ?? seg.content ?? '';
    if (typeof raw === 'string' && raw) {
        // 1. XML 中的 m_resid="xxx" 或 resid="xxx"
        const mResid = raw.match(/(?:m_resid|resid)=["']([^"']+)["']/i);
        if (mResid && mResid[1])
            return mResid[1];
        // 2. JSON 中的 resid / detail_1.resid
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
    if (typeof seg === 'object' && seg.resid) {
        return String(seg.resid);
    }
    return null;
}
/**
 * 统一解析合并转发消息并存入 mediaRefStore
 */
async function resolveForwardMessage(forwardId, onebot, meta) {
    let summary = '合并转发聊天记录';
    let previewMessages = [];
    if (forwardId && onebot) {
        try {
            const fwdRes = await (typeof onebot.getForwardMsg === 'function'
                ? onebot.getForwardMsg(forwardId)
                : onebot.callAction('get_forward_msg', { id: forwardId }));
            const list = fwdRes?.data?.messages || fwdRes?.messages || fwdRes?.data || (Array.isArray(fwdRes) ? fwdRes : []);
            if (Array.isArray(list)) {
                summary = `共 ${list.length} 条记录`;
                previewMessages = list.slice(0, 15).map((m) => {
                    const parsed = parseForwardNodeToText(m, {
                        groupId: meta?.groupId,
                        messageId: meta?.messageId,
                    });
                    return {
                        senderName: parsed.senderName,
                        text: parsed.text,
                    };
                });
            }
        }
        catch { }
    }
    const ref = mediaRefStore.saveForward({
        forwardId,
        summary,
        previewMessages,
        groupId: meta?.groupId,
        senderId: undefined,
        messageId: meta?.messageId,
    });
    const previewStr = previewMessages.length > 0
        ? ` 摘要: ${previewMessages.slice(0, 5).map((p) => `${p.senderName}: ${p.text}`).join('; ')}...`
        : '';
    return {
        text: ` [聊天记录:${summary}${previewStr} ref:${ref}] `,
        ref,
    };
}
/**
 * Convert OneBot message to Chaite UserMessage
 */
export async function oneBotToUserMessage(event, options = {}) {
    const maxRecentImages = typeof options.maxRecentImages === 'number' ? options.maxRecentImages : 3;
    let segments = [];
    const rawMsgAny = event.message;
    if (Array.isArray(rawMsgAny)) {
        segments = rawMsgAny;
    }
    else if (typeof rawMsgAny === 'string' && rawMsgAny.includes('[CQ:')) {
        segments = parseCqMessageToSegments(rawMsgAny);
    }
    else if (typeof event.raw_message === 'string' && event.raw_message.includes('[CQ:')) {
        segments = parseCqMessageToSegments(event.raw_message);
    }
    const contents = [];
    let isAtBot = false;
    let rawText = '';
    const imageSegments = [];
    // 0. Quoted / reply message resolution
    let quotedPrefix = '';
    const replySeg = segments.find((seg) => seg.type === 'reply');
    if (replySeg && options.onebot) {
        const quotedMsgId = replySeg.data?.id;
        if (quotedMsgId) {
            try {
                const quotedResp = await options.onebot.callAction('get_msg', { message_id: Number(quotedMsgId) });
                const quotedData = quotedResp?.data;
                if (quotedData && Array.isArray(quotedData.message)) {
                    const qSenderId = quotedData.sender?.user_id;
                    let quotedText = '';
                    for (const qSeg of quotedData.message) {
                        if (qSeg.type === 'text') {
                            quotedText += qSeg.data?.text || '';
                        }
                        else if (qSeg.type === 'image') {
                            imageSegments.push({
                                ...qSeg,
                                _quoteMeta: { senderId: qSenderId, messageId: quotedMsgId },
                            });
                        }
                        else if (qSeg.type === 'video') {
                            const file = qSeg.data?.file || qSeg.data?.url || '';
                            const url = qSeg.data?.url;
                            let name = qSeg.data?.name || qSeg.data?.file_name || '';
                            if (!name && typeof file === 'string') {
                                const rawName = file.split('/').pop()?.split('?')[0] || '';
                                if (rawName && rawName.includes('.'))
                                    name = rawName;
                            }
                            const extMatch = name ? name.match(/\.([a-zA-Z0-9]+)$/) : (typeof file === 'string' ? file.match(/\.([a-zA-Z0-9]+)$/) : null);
                            const ext = (extMatch ? extMatch[1] : qSeg.data?.ext || 'mp4').toLowerCase();
                            const displayLabel = name || `视频.${ext}`;
                            const ref = mediaRefStore.saveVideo({
                                file,
                                url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                                name: displayLabel,
                                ext,
                                fileSize: Number(qSeg.data?.file_size || qSeg.data?.size || 0) || undefined,
                                groupId: event.group_id,
                                senderId: qSenderId,
                                messageId: quotedMsgId,
                            });
                            quotedText += ` [视频:${displayLabel} ref:${ref}] `;
                        }
                        else if (qSeg.type === 'record') {
                            const file = qSeg.data?.file || qSeg.data?.url || '';
                            const url = qSeg.data?.url;
                            const duration = Number(qSeg.data?.duration || qSeg.data?.seconds || 0);
                            const ref = mediaRefStore.saveVoice({
                                file,
                                url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                                duration: duration || undefined,
                                groupId: event.group_id,
                                senderId: qSenderId,
                                messageId: quotedMsgId,
                            });
                            const durStr = duration > 0 ? ` (${duration}秒)` : '';
                            quotedText += ` [语音${durStr} ref:${ref}] `;
                        }
                        else if (qSeg.type === 'forward' || extractForwardIdFromSegment(qSeg)) {
                            const forwardId = extractForwardIdFromSegment(qSeg) || qSeg.data?.id || '';
                            const resolved = await resolveForwardMessage(forwardId, options.onebot, {
                                groupId: event.group_id,
                                messageId: quotedMsgId,
                            });
                            quotedText += resolved.text;
                        }
                        else if (qSeg.type === 'file') {
                            const name = qSeg.data?.name || qSeg.data?.file_name || '';
                            const file = qSeg.data?.file || '';
                            const fileId = qSeg.data?.file_id || qSeg.data?.id || '';
                            const url = qSeg.data?.url;
                            const size = Number(qSeg.data?.file_size || qSeg.data?.size || 0) || undefined;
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
                                senderId: qSenderId,
                                messageId: quotedMsgId,
                            });
                            quotedText += ` [文件:${displayLabel}${sizeStr} ref:${ref}] `;
                        }
                    }
                    if (quotedText.trim()) {
                        quotedPrefix = `[引用消息: "${quotedText.trim()}"]\n`;
                    }
                }
            }
            catch (err) {
                console.warn(`[Message] Failed to fetch quoted message ${quotedMsgId}:`, err.message);
            }
        }
    }
    // 1. First pass: extract text and collect all image segments
    for (const seg of segments) {
        if (seg.type === 'at') {
            const qq = String(seg.data?.qq);
            if (options.botUin && qq === String(options.botUin)) {
                isAtBot = true;
            }
            else {
                rawText += ` @${qq} `;
            }
        }
        else if (seg.type === 'text') {
            rawText += seg.data?.text || '';
        }
        else if (seg.type === 'image') {
            imageSegments.push(seg);
        }
        else if (seg.type === 'video') {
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
            rawText += ` [视频:${displayLabel} ref:${ref}] `;
        }
        else if (seg.type === 'file') {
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
            rawText += ` [文件:${displayLabel}${sizeStr} ref:${ref}] `;
        }
        else if (seg.type === 'record') {
            const file = seg.data?.file || seg.data?.url || '';
            const url = seg.data?.url;
            const duration = Number(seg.data?.duration || seg.data?.seconds || 0);
            const ref = mediaRefStore.saveVoice({
                file,
                url: typeof url === 'string' && url.startsWith('http') ? url : undefined,
                duration: duration || undefined,
                groupId: event.group_id,
                senderId: event.user_id,
                messageId: event.message_id,
            });
            const durStr = duration > 0 ? ` (${duration}秒)` : '';
            rawText += ` [语音${durStr} ref:${ref}] `;
        }
        else if (seg.type === 'forward' || extractForwardIdFromSegment(seg)) {
            const forwardId = extractForwardIdFromSegment(seg) || seg.data?.id || '';
            const resolved = await resolveForwardMessage(forwardId, options.onebot, {
                groupId: event.group_id,
                messageId: event.message_id,
            });
            rawText += resolved.text;
        }
        else if (seg.type === 'json' || seg.type === 'xml' || seg.type === 'card' || seg.type === 'share') {
            const fwdId = extractForwardIdFromSegment(seg);
            if (fwdId) {
                const resolved = await resolveForwardMessage(fwdId, options.onebot, {
                    groupId: event.group_id,
                    messageId: event.message_id,
                });
                rawText += resolved.text;
            }
            else {
                // 小程序/链接/分享卡片：本身没有 text 段，不处理就会得到空消息体
                rawText += ` ${describeCardSegment(seg)} `;
            }
        }
        else if (seg.type === 'face' || seg.type === 'mface' || seg.type === 'sface') {
            rawText += ' [表情] ';
        }
    }
    // icqq 把 xml/json 卡片当「独立元素」解析：e.message 段数组里根本没有对应段，
    // 卡片原文只留在 e.msg（Parser 里 content = elem.data）。段数组一个字符都没取到时
    // 用这份原文兜底，否则整条消息会变成空 content，请求直接 500。
    if (!rawText.trim() && imageSegments.length === 0) {
        const fallback = [event.text, event.raw_message, event.raw?.raw_message]
            .find((v) => typeof v === 'string' && v.trim());
        if (fallback) {
            const text = String(fallback).trim();
            const fallbackFwdId = extractForwardIdFromSegment({ content: text });
            if (fallbackFwdId) {
                const resolved = await resolveForwardMessage(fallbackFwdId, options.onebot, {
                    groupId: event.group_id,
                    messageId: event.message_id,
                });
                rawText += resolved.text;
            }
            else {
                rawText = describeCardText(text) ?? text;
            }
        }
    }
    // 2. Second pass: limit images to recent maxRecentImages
    // Older images are downgraded to [图片 ref:xxx]
    const recentStartIndex = Math.max(0, imageSegments.length - maxRecentImages);
    for (let idx = 0; idx < imageSegments.length; idx++) {
        const seg = imageSegments[idx];
        const rawTarget = seg.data?.url || seg.data?.file || '';
        const refId = (rawTarget || `img_${idx}`).slice(-8);
        if (idx < recentStartIndex) {
            // Exceeded recent image cap -> register ref and downgrade to placeholder
            const qMeta = seg._quoteMeta;
            const downgradedRef = mediaRefStore.saveImage({
                url: typeof rawTarget === 'string' && rawTarget.startsWith('http') ? rawTarget : undefined,
                file: seg.data?.file,
                groupId: event.group_id,
                senderId: qMeta?.senderId ?? event.user_id,
                messageId: qMeta?.messageId ?? event.message_id,
            });
            rawText += ` [图片 ref:${downgradedRef}（历史图片已转为引用）] `;
            continue;
        }
        let rawBuffer = null;
        let detectedMime = null;
        if (rawTarget) {
            const res = await fetchRawImageBuffer(rawTarget);
            if (res) {
                rawBuffer = res.buffer;
                detectedMime = res.mime;
            }
        }
        // 若直接解析失败且存在 file 参数，尝试调用 OneBot get_image 刷新有效链接或拉取本地文件
        if (!rawBuffer && seg.data?.file && options.onebot) {
            try {
                const caller = options.onebot.callAction ? options.onebot.callAction.bind(options.onebot) : (options.onebot.send ? options.onebot.send.bind(options.onebot) : null);
                if (caller) {
                    const resp = await caller('get_image', { file: seg.data.file });
                    const fetchedTarget = resp?.data?.url || resp?.data?.file;
                    if (fetchedTarget) {
                        const res = await fetchRawImageBuffer(fetchedTarget);
                        if (res) {
                            rawBuffer = res.buffer;
                            detectedMime = res.mime;
                        }
                    }
                }
            }
            catch (err) {
                console.warn(`[Message] Failed to fetch image via get_image for ${seg.data?.file}:`, err?.message || err);
            }
        }
        if (!rawBuffer) {
            rawText += ` [图片解析失败: ${refId}] `;
            continue;
        }
        let buf = rawBuffer;
        const mimeType = detectedMime || 'image/jpeg';
        if (mimeType === 'image/gif' && buf.length > 1.2 * 1024 * 1024) {
            const opt = optimizeGifBuffer(buf, 1.2 * 1024 * 1024);
            if (opt.method === 'compressed_anim') {
                console.log(`[Message] Compressed animated GIF (${(buf.length / 1024 / 1024).toFixed(2)}MB -> ${(opt.buffer.length / 1024).toFixed(1)}KB) preserving motion`);
                buf = opt.buffer;
            }
            else if (opt.method === 'first_frame') {
                console.log(`[Message] Optimized large GIF (${(buf.length / 1024 / 1024).toFixed(2)}MB -> ${(opt.buffer.length / 1024).toFixed(1)}KB) by first-frame fallback`);
                buf = opt.buffer;
            }
        }
        let finalMime = mimeType;
        try {
            const cfg = getConfig();
            const compResult = await compressImageBuffer(buf, mimeType, cfg?.vision?.compression);
            buf = compResult.buffer;
            finalMime = compResult.mimeType;
        }
        catch { }
        if (buf.length > 2.5 * 1024 * 1024) {
            console.warn(`[Message] Skipping oversized image (${(buf.length / 1024 / 1024).toFixed(2)}MB > 2.5MB) to avoid payload rejection`);
            rawText += ` [图片过大已略过: ${refId}] `;
            continue;
        }
        const base64 = buf.toString('base64');
        // 同时注册并持久缓存到 refStore 中，并将 ref 附着到图片块供当前轮次视觉锚定与工具调用传参
        const qMeta = seg._quoteMeta;
        const savedRef = mediaRefStore.saveImage({
            url: typeof rawTarget === 'string' && rawTarget.startsWith('http') ? rawTarget : undefined,
            file: seg.data?.file,
            base64,
            mimeType: finalMime,
            groupId: event.group_id,
            senderId: qMeta?.senderId ?? event.user_id,
            messageId: qMeta?.messageId ?? event.message_id,
        });
        contents.push({
            type: 'image',
            image: base64,
            mimeType: finalMime,
            ref: savedRef,
        });
    }
    let cleanText = rawText.trim();
    const fullPromptText = quotedPrefix ? `${quotedPrefix}${cleanText}` : cleanText;
    if (fullPromptText) {
        contents.unshift({
            type: 'text',
            text: fullPromptText,
        });
    }
    return {
        userMessage: {
            role: 'user',
            content: contents,
        },
        isAtBot,
        rawText,
        cleanText,
    };
}
/**
 * Split text into chunks to comply with QQ platform length limits
 */
export function splitTextIntoChunks(text, maxLength = 1500) {
    if (text.length <= maxLength)
        return [text];
    const chunks = [];
    const lines = text.split('\n');
    let current = '';
    for (const line of lines) {
        if ((current + '\n' + line).length > maxLength) {
            if (current) {
                chunks.push(current.trim());
                current = '';
            }
            if (line.length > maxLength) {
                // Line itself exceeds maxLength, split hard
                for (let i = 0; i < line.length; i += maxLength) {
                    chunks.push(line.slice(i, i + maxLength));
                }
            }
            else {
                current = line;
            }
        }
        else {
            current = current ? `${current}\n${line}` : line;
        }
    }
    if (current.trim()) {
        chunks.push(current.trim());
    }
    return chunks;
}
/**
 * Format Chaite ModelResponse into packets that comply with QQ constraints:
 * - Text chunks and media (image/audio) are separated into individual messages.
 * - Text chunks are limited to maxMessageLength.
 */
export function formatModelResponse(response, replyMessageId, maxLength = 1500, ignoreReasoning = false) {
    const packets = [];
    let combinedText = '';
    let reasoningText = '';
    const mediaSegments = [];
    for (const item of response.contents) {
        if (item.type === 'text') {
            combinedText += item.text || '';
        }
        else if (item.type === 'reasoning') {
            reasoningText += item.text || '';
        }
        else if (item.type === 'image') {
            const img = item.image;
            const fileData = img.startsWith('http') ? img : (img.startsWith('base64://') ? img : `base64://${img}`);
            mediaSegments.push({
                type: 'image',
                data: { file: fileData },
            });
        }
    }
    let fullText = combinedText.trim();
    if (!ignoreReasoning && reasoningText && !fullText) {
        fullText = `💭 思考过程:\n${reasoningText.trim()}`;
    }
    if (fullText) {
        const textChunks = splitTextIntoChunks(fullText, maxLength);
        for (let i = 0; i < textChunks.length; i++) {
            const segs = [];
            // Add reply quote only to the very first text chunk
            if (i === 0 && replyMessageId) {
                segs.push({
                    type: 'reply',
                    data: { id: replyMessageId },
                });
            }
            segs.push({
                type: 'text',
                data: { text: textChunks[i] },
            });
            packets.push(segs);
        }
    }
    // QQ Platform constraint: Images must NOT be sent simultaneously in the same message with text
    // So each image is sent as a standalone packet
    for (const media of mediaSegments) {
        packets.push([media]);
    }
    return packets;
}
