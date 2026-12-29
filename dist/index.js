import { loadConfig, getConfig, saveConfig } from './config.js';
import { matchChaiteCommand, buildHelpText } from './commands.js';
import { initChaiteStorage } from './storage.js';
import { startWebServer } from './server.js';
import { checkPermission, getEffectiveMasters, banTarget, unbanTarget, parseDuration, isTargetBanned } from './guard.js';
import { oneBotToUserMessage, formatModelResponse } from './onebot/message.js';
import { groupHistoryBuffer, groupMessageRefStore, parseCqMessageToSegments } from './context/groupHistoryBuffer.js';
import { mediaRefStore } from './onebot/refStore.js';
import { pluginManager } from './plugin/index.js';
import { runSystemUpdate, restartProcess, registerRestartCleanup } from './systemUpdate.js';
import { Chaite, drivers, ChaiteContext } from './core/index.js';
async function bootstrapOnce() {
    console.log('==============================================');
    console.log('🚀 Starting Chaite');
    console.log('==============================================');
    const config = loadConfig();
    console.log(`[Config] Allowed Groups (Whitelist): [${config.management.whiteGroups.join(', ')}]`);
    // 1. Initialize SQLite Database & Chaite Subsystems
    const storageCtx = await initChaiteStorage();
    globalThis.chaiteStorageCtx = storageCtx;
    pluginManager.setDriver(storageCtx.mainDriver);
    globalThis.chaitePluginManager = pluginManager;
    globalThis.mediaRefStore = mediaRefStore;
    globalThis.groupHistoryBuffer = groupHistoryBuffer;
    globalThis.groupMessageRefStore = groupMessageRefStore;
    globalThis.groupHistoryBuffer = groupHistoryBuffer;
    // 1.1 Register Core Message Pipeline (AI conversation & system commands)
    pluginManager.setMessagePipelineHandler(async (event, chatOptions) => {
        try {
            return await handleMessage(event, storageCtx, chatOptions);
        }
        catch (err) {
            console.error('[Runner] Error handling pipeline message:', err);
        }
    });
    // 1.2 Load all plugins (adapter-onebot, sample-bot, echo, etc.)
    await pluginManager.loadAll();
    // 2. Start Web Dashboard
    const { server } = startWebServer(config);
    registerRestartCleanup(() => new Promise((resolve) => {
        try {
            groupHistoryBuffer.flushSync();
        }
        catch { }
        try {
            server.close(() => resolve());
        }
        catch {
            resolve();
        }
    }));
    // 3. Start periodic history & image maintenance
    const runMaintenanceJob = async () => {
        try {
            const curCfg = getConfig();
            const retentionDays = curCfg.maintenance?.historyRetentionDays ?? 30;
            const autoCleanImages = curCfg.maintenance?.autoCleanImages !== false;
            if (retentionDays > 0) {
                const before = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
                const pruneRes = await storageCtx.historyStorage.pruneHistory({ before });
                let imgCleanRes = { deleted: 0, total: 0 };
                if (autoCleanImages) {
                    imgCleanRes = await storageCtx.historyStorage.cleanupUnusedImages();
                }
                if (pruneRes.deleted > 0 || imgCleanRes.deleted > 0) {
                    console.log(`[Maintenance] Auto-cleanup: pruned ${pruneRes.deleted} expired message(s), unlinked ${imgCleanRes.deleted} unused image(s).`);
                }
            }
            else if (autoCleanImages) {
                const imgCleanRes = await storageCtx.historyStorage.cleanupUnusedImages();
                if (imgCleanRes.deleted > 0) {
                    console.log(`[Maintenance] Auto-cleanup: unlinked ${imgCleanRes.deleted} unused image(s).`);
                }
            }
            // 回收 SQLite 删除后累积的空闲页（仅当空闲页 >= 512 页 ≈ 2MB 时触发）
            for (const dbName of ['history', 'operation_logs', 'main']) {
                try {
                    const drv = drivers.get(dbName);
                    if (drv && typeof drv.vacuum === 'function') {
                        await drv.vacuum({ minFreePages: 512 });
                    }
                }
                catch (vacErr) {
                    console.warn(`[Maintenance] SQLite vacuum (${dbName}) failed:`, vacErr?.message || vacErr);
                }
            }
        }
        catch (err) {
            console.warn('[Maintenance] Auto maintenance task encountered error:', err?.message || err);
        }
    };
    // Initial check after 30 seconds, then repeat every 24 hours
    const maintenanceTimer = setTimeout(runMaintenanceJob, 30_000);
    const maintenanceInterval = setInterval(runMaintenanceJob, 24 * 60 * 60 * 1000);
    // 4. Start periodic memory usage check & auto-restart on threshold exceeded
    let consecutiveHighMemCount = 0;
    let isRestartingDueToMemory = false;
    const checkMemoryUsage = () => {
        if (isRestartingDueToMemory)
            return;
        try {
            const curCfg = getConfig();
            const maxMb = Number(curCfg.maintenance?.maxMemoryMb) || 0;
            if (maxMb <= 0) {
                consecutiveHighMemCount = 0;
                return;
            }
            const mem = process.memoryUsage();
            const rssMb = Math.round(mem.rss / 1024 / 1024);
            const heapUsedMb = Math.round(mem.heapUsed / 1024 / 1024);
            if (rssMb >= maxMb) {
                consecutiveHighMemCount++;
                console.warn(`[Memory Monitor] Chaite 常驻物理内存 (RSS) 已达 ${rssMb}MB (上限: ${maxMb}MB, Heap: ${heapUsedMb}MB, 次数: ${consecutiveHighMemCount}/2)`);
                // 连续 2 次检测超标，触发平滑重启防溢出
                if (consecutiveHighMemCount >= 2) {
                    isRestartingDueToMemory = true;
                    console.warn(`[Memory Monitor] 内存占用持续超过上限 (${rssMb}MB >= ${maxMb}MB)，正在触发平滑自重启释放内存...`);
                    restartProcess(process.cwd(), 1000);
                }
            }
            else {
                consecutiveHighMemCount = 0;
            }
        }
        catch (err) {
            console.warn('[Memory Monitor] Check memory failed:', err?.message || err);
        }
    };
    const memoryCheckIntervalMs = Math.max(10_000, Number(getConfig().maintenance?.memoryCheckIntervalMs) || 60_000);
    const memoryCheckTimer = setInterval(checkMemoryUsage, memoryCheckIntervalMs);
    // Graceful shutdown
    const shutdown = async () => {
        console.log('\n[Runner] Shutting down...');
        clearTimeout(maintenanceTimer);
        clearInterval(maintenanceInterval);
        clearInterval(memoryCheckTimer);
        try {
            groupHistoryBuffer.flushSync();
        }
        catch { }
        server.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
async function isModelVisualCapable(preset) {
    try {
        const rawSpec = preset?.sendMessageOption?.model;
        if (!rawSpec)
            return false;
        let modelName = rawSpec;
        let channelIdent = '';
        if (rawSpec.includes('/')) {
            const slashIdx = rawSpec.indexOf('/');
            channelIdent = rawSpec.slice(0, slashIdx).trim();
            modelName = rawSpec.slice(slashIdx + 1).trim();
        }
        const chaite = Chaite.getInstance();
        const channelsManager = chaite?.getChannelsManager?.();
        if (!channelsManager)
            return false;
        let channel = undefined;
        if (channelIdent) {
            const allChannels = await channelsManager.listInstances();
            channel = allChannels.find((c) => c.name === channelIdent || c.id === channelIdent);
        }
        if (!channel && channelsManager.getChannelByModel) {
            const channels = await channelsManager.getChannelByModel(modelName);
            channel = channels?.find((c) => c.status === 'enabled') || channels?.[0];
        }
        if (!channel)
            return false;
        const features = channel.getOptionsForModel?.(modelName)?.features ||
            channel.models?.find((m) => m.name === modelName)?.features ||
            [];
        return Array.isArray(features) && features.includes('visual');
    }
    catch (err) {
        console.warn('[Runner] Failed to check visual capability:', err.message);
        return false;
    }
}
/**
 * 把本轮请求实际携带的对话消息渲染成操作日志用的 <chat_history> 区块。
 *
 * 只用于日志展示，不参与真实请求：模型看到的仍然是被注入过群聊上下文的原始
 * 消息数组。日志里把「对话上下文」和「群聊流水/花名册/环境」切开，方便按
 * 一问一答阅读，也不会因为流水每轮变长而看不清对话本身。
 */
function buildChatHistoryBlock(messages, opts) {
    const lines = [];
    let lastTime = opts.fallbackTime || '';
    const botLabel = opts.botLabel || '机器人';
    for (const msg of messages) {
        const role = msg?.role;
        if (role !== 'user' && role !== 'assistant')
            continue;
        const texts = [];
        let imageCount = 0;
        for (const part of msg.content || []) {
            if (!part)
                continue;
            if (part.type === 'text') {
                const t = String(part.text ?? '').trim();
                if (t)
                    texts.push(t);
            }
            else if (part.type === 'image') {
                imageCount++;
            }
        }
        let text = texts.join('\n').trim();
        if (!text && imageCount === 0)
            continue;
        // 兼容老数据：历史消息里可能还留着 `[#3 13:41]` 的流水序号前缀
        text = text.replace(/^\[#\d+\s+(\d{1,2}:\d{2})\]/, '[$1]');
        const timeMatch = text.match(/^\[(\d{1,2}:\d{2})\]/);
        if (timeMatch)
            lastTime = timeMatch[1];
        const imageNote = imageCount > 0 ? `[图片×${imageCount}]` : '';
        if (role === 'user') {
            lines.push([text, imageNote].filter(Boolean).join(' ').trim());
        }
        else {
            // assistant 消息本身不带时间戳，沿用上一条 user 的时间（同一轮对话）
            lines.push(`[${lastTime}] ${botLabel}: ${[text, imageNote].filter(Boolean).join(' ')}`.trim());
        }
    }
    if (lines.length === 0)
        return null;
    return `### 对话上下文\n<chat_history>\n${lines.join('\n')}\n</chat_history>`;
}
export async function handleMessage(event, storageCtx, chatOptions) {
    const config = getConfig();
    const rawEvent = event.raw || {};
    const onebotAdapter = event.client || globalThis.onebotAdapter || rawEvent._adapter;
    // 戳一戳与通知类事件拦截：
    // 1. 如果是戳一戳事件，仅允许戳 Bot（isSelfPoke）进入后续 AI 对话流水线；群友互戳直接结束
    // 2. 其他非聊天事件（notice / request / recall 等）不进入 AI 对话处理流
    const rawBotUin = event.selfId || rawEvent.self_id || config.onebot?.botUin || onebotAdapter?.getSelfId?.();
    const isSelfPoke = Boolean(event?.isPoke) &&
        (Boolean(event.isSelfPoke) ||
            (event.targetId !== undefined && rawBotUin !== undefined && String(event.targetId) === String(rawBotUin)));
    if (event?.isPoke) {
        if (!isSelfPoke) {
            return;
        }
    }
    else if ((event?.eventType && event.eventType !== 'message') ||
        (rawEvent.post_type && rawEvent.post_type !== 'message')) {
        return;
    }
    // 规范化 isGroup/isPrivate：bridge/chat 与插件内嵌路径构造的是普通对象（非
    // ChaiteEvent 类实例），没有 event.js 里的派生 getter。缺失时按 type/raw 推导，
    // 否则群聊上下文注入（event.isGroup 判断）、群会话 ID 等全部失效。
    if (event && typeof event === 'object') {
        if (event.isGroup === undefined) {
            ;
            event.isGroup =
                event.type === 'group_message' ||
                    rawEvent.message_type === 'group' ||
                    rawEvent.isGroup === true;
        }
        if (event.isPrivate === undefined) {
            ;
            event.isPrivate =
                event.type === 'private_message' ||
                    rawEvent.message_type === 'private' ||
                    rawEvent.isPrivate === true;
        }
        // selfId 规范化：bridge/插件内嵌路径的 virtualAdapter.getSelfId() 返回 0，
        // 宿主（如 chatgpt-plugin）通过 raw.self_id 注入真实机器人 QQ 号
        if (event.selfId === undefined && rawEvent.self_id !== undefined && rawEvent.self_id !== 0) {
            ;
            event.selfId = String(rawEvent.self_id);
        }
        // replyId 与 getReply/getReplyImages 跨协议引用统一补齐：
        if (event.replyId === undefined) {
            let rId = null;
            if (Array.isArray(rawEvent.message)) {
                const seg = rawEvent.message.find((s) => s.type === 'reply');
                if (seg?.data?.id)
                    rId = seg.data.id;
            }
            if (!rId && typeof rawEvent.raw_message === 'string') {
                const m = rawEvent.raw_message.match(/\[CQ:reply,id=(-?\d+)\]/);
                if (m)
                    rId = m[1];
            }
            if (!rId && typeof event.rawText === 'string') {
                const m = event.rawText.match(/\[CQ:reply,id=(-?\d+)\]/);
                if (m)
                    rId = m[1];
            }
            ;
            event.replyId = rId;
        }
        if (typeof event.getReply !== 'function') {
            let cachedRep = null;
            let repLoaded = false;
            event.getReply = async () => {
                if (repLoaded)
                    return cachedRep;
                repLoaded = true;
                const rawReply = rawEvent.reply || rawEvent.source;
                if (rawReply && typeof rawReply === 'object') {
                    const replyImgs = [];
                    let replyTxt = '';
                    if (Array.isArray(rawReply.message)) {
                        for (const s of rawReply.message) {
                            if (s.type === 'text')
                                replyTxt += s.data?.text || s.text || '';
                            else if (s.type === 'image')
                                replyImgs.push({ url: s.data?.url || s.url || s.data?.file || '' });
                        }
                    }
                    else if (typeof rawReply.raw_message === 'string') {
                        replyTxt = rawReply.raw_message;
                    }
                    cachedRep = {
                        messageId: rawReply.message_id || rawReply.id || event.replyId || 0,
                        userId: rawReply.user_id || rawReply.sender?.user_id,
                        sender: {
                            userId: rawReply.sender?.user_id || rawReply.user_id || 0,
                            nickname: rawReply.sender?.nickname || '',
                            card: rawReply.sender?.card || '',
                        },
                        text: replyTxt.trim(),
                        rawText: rawReply.raw_message || replyTxt,
                        images: replyImgs,
                        raw: rawReply,
                    };
                    return cachedRep;
                }
                const rId = event.replyId;
                if (!rId)
                    return null;
                const caller = onebotAdapter?.callAction ? onebotAdapter.callAction.bind(onebotAdapter) : null;
                if (caller) {
                    try {
                        const res = await caller('get_msg', { message_id: Number(rId) });
                        const msgData = res?.data || res;
                        if (!msgData)
                            return null;
                        let replyTxt = '';
                        const replyImgs = [];
                        if (Array.isArray(msgData.message)) {
                            for (const s of msgData.message) {
                                if (s.type === 'text')
                                    replyTxt += s.data?.text || '';
                                else if (s.type === 'image')
                                    replyImgs.push({ url: s.data?.url || s.data?.file || '' });
                            }
                        }
                        else if (typeof msgData.raw_message === 'string') {
                            const cqMatches = [...msgData.raw_message.matchAll(/\[CQ:image,([^\]]+)\]/g)];
                            for (const m of cqMatches) {
                                const mUrl = m[1].match(/url=([^,\]]+)/)?.[1];
                                const mFile = m[1].match(/file=([^,\]]+)/)?.[1];
                                replyImgs.push({ url: mUrl || mFile || '' });
                            }
                            replyTxt = msgData.raw_message.replace(/\[CQ:[^\]]+\]/g, '').trim();
                        }
                        const senderData = msgData.sender || {};
                        cachedRep = {
                            messageId: msgData.message_id || rId,
                            userId: senderData.user_id || msgData.user_id,
                            sender: {
                                userId: senderData.user_id || msgData.user_id || 0,
                                nickname: senderData.nickname || '',
                                card: senderData.card || '',
                            },
                            text: replyTxt.trim(),
                            rawText: msgData.raw_message || replyTxt,
                            images: replyImgs,
                            raw: msgData,
                        };
                        return cachedRep;
                    }
                    catch {
                        return null;
                    }
                }
                return null;
            };
            event.getReplyImages = async () => {
                const rep = await event.getReply();
                return rep?.images || [];
            };
            event.getAllImages = async (includeReply = true) => {
                if (Array.isArray(event.images) && event.images.length > 0)
                    return event.images;
                if (includeReply)
                    return event.getReplyImages();
                return [];
            };
            if (!event.source) {
                Object.defineProperty(event, 'source', {
                    get: () => event.getReply(),
                    configurable: true,
                    enumerable: true,
                });
            }
        }
    }
    // 主人列表：面板配置（config.management.masterUsers）优先；未配置时回退宿主注入的
    // raw.masters（如 Yunzai 的 other.yaml masterQQ）；两者皆无则维持「全员主人」语义。
    // 用于指令权限判定与群聊环境元信息展示。
    const effectiveMasters = getEffectiveMasters(rawEvent, config).map(String);
    // Record group message into rolling buffer so future turns have full context
    // 注意：群聊流水应客观记录群内所有发言（包括被用户黑名单拦截的机器人发言及戳一戳动作），
    // 避免上下文断层或后续群友引用时丢失上下文；
    // 但若群本身已被黑名单封禁或不在群白名单内，则不维护该群的流水。
    const targetGroupId = event.groupId || rawEvent.group_id;
    let recordedCurrentMessageId = rawEvent.message_id;
    if (targetGroupId) {
        const gid = Number(targetGroupId);
        const isGroupAllowed = !isTargetBanned(gid, 'group', config) &&
            (config.management.whiteGroups.length === 0 || config.management.whiteGroups.includes(gid));
        if (isGroupAllowed) {
            if (rawEvent.message_type === 'group') {
                await groupHistoryBuffer.recordMessage(rawEvent, onebotAdapter);
                // 用校正后的真实群名片同步回 event.sender，避免 <chat_environment> 与本轮发言头继续展示协议端卡住的旧名片
                const senderUid = event.userId || rawEvent.user_id;
                if (senderUid && event.sender) {
                    const freshMeta = groupHistoryBuffer.getCachedMemberMeta(gid, senderUid);
                    if (freshMeta?.cardFetched) {
                        event.sender.card = freshMeta.card || '';
                        if (freshMeta.nickname)
                            event.sender.nickname = freshMeta.nickname;
                    }
                }
            }
            else if (event.isPoke && isSelfPoke) {
                const pokeUid = event.userId || rawEvent.operator_id || rawEvent.user_id;
                if (pokeUid && onebotAdapter && (!event.sender?.nickname && !event.sender?.card)) {
                    const meta = await groupHistoryBuffer.fetchMemberMeta(gid, pokeUid, onebotAdapter).catch(() => undefined);
                    if (meta && event.sender) {
                        if (meta.nickname)
                            event.sender.nickname = meta.nickname;
                        if (meta.cardFetched)
                            event.sender.card = meta.card || '';
                    }
                }
                const pokeActionText = event._pokeSummaryText || '[戳了你一下]';
                const pokeMsgId = event.messageId || `poke_${Date.now()}_${pokeUid || 'u'}`;
                recordedCurrentMessageId = groupHistoryBuffer.recordCustomMessage(gid, {
                    userId: pokeUid,
                    nickname: event.sender?.nickname || '',
                    card: event.sender?.card || '',
                    text: pokeActionText,
                    messageId: pokeMsgId,
                });
            }
        }
    }
    // 1. Check permissions (Enforce dynamic black/white lists via config)
    // 判定当前事件/消息是否允许触发 Bot（若发送者在黑名单中，阻断其触发 Bot 响应与命令，但上方已确保流水被记录）
    const senderUserId = event.userId || rawEvent.operator_id || rawEvent.user_id;
    if (senderUserId && isTargetBanned(senderUserId, 'user', config)) {
        return;
    }
    const perm = checkPermission({
        user_id: senderUserId,
        group_id: event.groupId || rawEvent.group_id,
        message_type: (event.groupId || rawEvent.group_id) ? 'group' : 'private',
        ...rawEvent,
    }, config);
    if (!perm.allow) {
        return;
    }
    // 2. Convert message to Chaite format
    // 自身 QQ 优先级：宿主注入的 event.selfId > 适配器 getSelfId() > 面板配置
    const eventSelfId = event.selfId ? String(event.selfId) : '';
    const adapterSelfId = onebotAdapter?.getSelfId ? onebotAdapter.getSelfId() : undefined;
    const botUin = eventSelfId || adapterSelfId || config.onebot?.botUin || 0;
    // 回填运行时 config：群流水花名册/伪造消息标记等处直接读 config.onebot.botUin，
    // bridge/内嵌路径原本永远拿不到真实 uin，这里仅在其为空时补齐（不覆盖面板显式配置）
    if (botUin && !config.onebot?.botUin) {
        config.onebot = { ...(config.onebot || {}), botUin: String(botUin) };
    }
    const { userMessage, isAtBot, cleanText } = await oneBotToUserMessage(rawEvent, {
        botUin,
        maxRecentImages: config.vision?.maxRecentImages,
        onebot: onebotAdapter,
    });
    if (event.isPoke) {
        userMessage.content = [{ type: 'text', text: event._pokeSummaryText || '[戳了你一下]' }];
    }
    // 本轮注入的上下文（场景协议/流水/花名册/环境/附图）最终放在了哪里：
    //   · 并入历史首条 user 时，它不在 userMessage.content 里 —— 日志要单独补上；
    //   · 并入本轮消息时，userMessage.content 已包含它 —— 日志不能再补。
    // 由 installPrependContext 在真正发请求时确定，供操作日志还原「模型实际看到的本轮输入」。
    let logPrependedParts = [];
    // 日志展示用：本轮请求实际携带的「对话上下文」（历史 + 本轮发言，不含注入块）。
    // prependContext 在注入之前抓一份快照，操作日志据此渲染 <chat_history> 一问一答区块。
    let logConversationMessages = [];
    // 本轮是否注入了上下文块（场景协议/流水/花名册/环境/附图）。
    // 有注入时即使本轮发言为空，请求本身仍然有效，不能按空消息跳过。
    let hasInjectedContext = false;
    // 本轮发言时间（[HH:mm]），供日志补 assistant 行时间；群聊分支里赋值
    let logCurrentMsgTime = '';
    // 3. Handle Chaite internal management & utility commands
    // 指令注册表见 src/commands.ts（单一来源）：分发按表匹配执行，宿主适配器
    // （如 chatgpt-plugin）通过 GET /api/bridge/commands 获取同一张表来决定
    // 转发哪些消息，宿主侧不再各自硬编码指令。
    const cmdPrefix = (config.chat.commandPrefix || '#').trim();
    const pokeInputText = event._pokeSummaryText || '[戳了你一下]';
    const currentText = chatOptions?.input !== undefined
        ? String(chatOptions.input).trim()
        : (event.isPoke
            ? pokeInputText
            : (event.text || cleanText || '').trim());
    if (chatOptions?.input !== undefined) {
        userMessage.content = [{ type: 'text', text: String(chatOptions.input) }];
    }
    else if (event.isPoke) {
        userMessage.content = [{ type: 'text', text: pokeInputText }];
    }
    const masterUsers = effectiveMasters.map(Number);
    const isMaster = effectiveMasters.length === 0 || masterUsers.includes(Number(event.userId));
    // 严格主人判定：仅用于环境元信息、花名册与人设上下文，绝不宽容回退为全员主人
    const isStrictMaster = masterUsers.length > 0 && masterUsers.includes(Number(event.userId));
    const cmdHit = matchChaiteCommand(currentText, cmdPrefix);
    if (cmdHit) {
        switch (cmdHit.command.name) {
            case 'help': {
                await event.reply(buildHelpText(cmdPrefix, isMaster));
                return;
            }
            case 'reset': {
                const userPrefix = event.isGroup
                    ? `conv_group_${event.groupId}_${event.userId}_`
                    : `conv_private_${event.userId}_`;
                try {
                    // SqlHistoryManager 的表名是 history（历史遗留 bug：曾写死 messages 导致 no such table）
                    const historyDriver = drivers.get('history');
                    await historyDriver.run(`DELETE FROM history WHERE conversationId LIKE ?`, [`${userPrefix}%`]);
                    await event.reply('✨ 已结束并清空你当前所有的预设对话上下文。');
                }
                catch (err) {
                    console.error('[Runner] Error clearing user conversation:', err);
                    await event.reply('清空上下文失败，请稍后重试。');
                }
                return;
            }
            case 'clearGroup': {
                if (!event.isGroup) {
                    await event.reply('❌ 该指令仅在群聊中可用。');
                    return;
                }
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                groupHistoryBuffer.clear(event.groupId);
                await event.reply('🧹 已成功清空本群当前的群聊消息流水与上下文缓冲。');
                return;
            }
            case 'resetAll': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                try {
                    const historyDriver = drivers.get('history');
                    await historyDriver.run(`DELETE FROM history`);
                    groupHistoryBuffer.clearAll();
                    await event.reply('🧹 已成功结束并清空所有用户与所有群聊的全部预设对话上下文，并重置群聊流水缓冲。');
                }
                catch (err) {
                    console.error('[Runner] Error clearing all conversations:', err);
                    await event.reply('清空全部会话失败，请稍后重试。');
                }
                return;
            }
            case 'banGroup': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                const parts = cmdHit.arg.trim().split(/\s+/);
                const targetGroup = Number(parts[0]) || (event.groupId ? Number(event.groupId) : 0);
                const durationStr = parts[1] || '';
                if (!targetGroup) {
                    await event.reply(`⚠️ 请指定要拉黑的群号，例如: ${cmdPrefix}拉黑群 123456 [时长如 1h]`);
                    return;
                }
                const durationMs = parseDuration(durationStr);
                if (durationMs) {
                    const res = banTarget(targetGroup, 'group', durationMs);
                    const expireDate = new Date(res.expireAt).toLocaleTimeString();
                    await event.reply(`⏳ 已将群聊 [${targetGroup}] 临时加入黑名单 (${durationStr}，将于 ${expireDate} 自动解黑)。`);
                    return;
                }
                banTarget(targetGroup, 'group', null);
                if (!config.management.blackGroups.includes(targetGroup)) {
                    config.management.blackGroups.push(targetGroup);
                    saveConfig(config);
                }
                await event.reply(`✅ 已成功将群聊 [${targetGroup}] 加入全局黑名单。`);
                return;
            }
            case 'unbanGroup': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                const targetGroup = Number(cmdHit.arg.trim().split(/\s+/)[0]) || (event.groupId ? Number(event.groupId) : 0);
                if (!targetGroup) {
                    await event.reply(`⚠️ 请指定要解除拉黑的群号，例如: ${cmdPrefix}解黑群 123456`);
                    return;
                }
                unbanTarget(targetGroup, 'group');
                config.management.blackGroups = config.management.blackGroups.filter(g => g !== targetGroup);
                saveConfig(config);
                await event.reply(`✅ 已成功将群聊 [${targetGroup}] 从全局黑名单移除。`);
                return;
            }
            case 'banUser': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                let targetUser = 0;
                let durationStr = '';
                const parts = cmdHit.arg.trim().split(/\s+/).filter(Boolean);
                if (Array.isArray(rawEvent.message)) {
                    const atSeg = rawEvent.message.find((seg) => seg.type === 'at');
                    if (atSeg && atSeg.data?.qq) {
                        targetUser = Number(atSeg.data.qq);
                        durationStr = parts[0] || '';
                    }
                }
                if (!targetUser && parts.length > 0) {
                    targetUser = Number(parts[0]);
                    durationStr = parts[1] || '';
                }
                if (!targetUser) {
                    await event.reply(`⚠️ 请指定要拉黑的用户，例如: ${cmdPrefix}拉黑 10001 10m 或 ${cmdPrefix}拉黑 @群友 1h`);
                    return;
                }
                const durationMs = parseDuration(durationStr);
                if (durationMs) {
                    const res = banTarget(targetUser, 'user', durationMs);
                    const expireDate = new Date(res.expireAt).toLocaleTimeString();
                    await event.reply(`⏳ 已将用户 [${targetUser}] 临时加入黑名单 (${durationStr}，将于 ${expireDate} 自动解黑)。`);
                    return;
                }
                banTarget(targetUser, 'user', null);
                if (!config.management.blackUsers.includes(targetUser)) {
                    config.management.blackUsers.push(targetUser);
                    saveConfig(config);
                }
                await event.reply(`✅ 已成功将用户 [${targetUser}] 加入全局黑名单。`);
                return;
            }
            case 'unbanUser': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                let targetUser = 0;
                if (Array.isArray(rawEvent.message)) {
                    const atSeg = rawEvent.message.find((seg) => seg.type === 'at');
                    if (atSeg && atSeg.data?.qq) {
                        targetUser = Number(atSeg.data.qq);
                    }
                }
                if (!targetUser) {
                    targetUser = Number(cmdHit.arg.trim().split(/\s+/)[0]);
                }
                if (!targetUser) {
                    await event.reply(`⚠️ 请指定要解除拉黑的用户，例如: ${cmdPrefix}解黑 10001 或 ${cmdPrefix}解黑 @群友`);
                    return;
                }
                unbanTarget(targetUser, 'user');
                config.management.blackUsers = config.management.blackUsers.filter(u => u !== targetUser);
                saveConfig(config);
                await event.reply(`✅ 已成功将用户 [${targetUser}] 从全局黑名单移除。`);
                return;
            }
            case 'presets': {
                try {
                    const allPresets = await storageCtx.presetManager.getAllPresets();
                    if (!allPresets || allPresets.length === 0) {
                        await event.reply('当前暂未配置任何预设。');
                        return;
                    }
                    const lines = ['📋 【Chaite 可用预设列表】'];
                    allPresets.forEach((p, idx) => {
                        const pfxs = Array.isArray(p.prefixes) && p.prefixes.length > 0 ? p.prefixes : (p.prefix ? [p.prefix] : []);
                        const prefixStr = pfxs.length > 0 ? ` [前缀: "${pfxs.join(', ')}"${p.prefixAnywhere !== false ? '·任意匹配' : '·开头匹配'}]` : ' [无前缀]';
                        const modelStr = p.sendMessageOption?.model || p.model ? ` (${p.sendMessageOption?.model || p.model})` : '';
                        lines.push(`${idx + 1}. ${p.name || '未命名'}${prefixStr}${modelStr}`);
                    });
                    await event.reply(lines.join('\n'));
                }
                catch (err) {
                    console.error('[Runner] Error fetching presets list:', err);
                    await event.reply('获取预设列表失败。');
                }
                return;
            }
            case 'status': {
                const channels = await storageCtx.channelsManager.storage.listItems();
                const presets = await storageCtx.presetManager.getAllPresets();
                const statusText = [
                    '【Chaite 运行状态】',
                    '架构: node-chaite 原生独立运行',
                    '适配层: OneBot v11 (Plugin 解耦模式)',
                    `已加载渠道数: ${channels.length}`,
                    `可用预设数: ${presets.length}`,
                    '状态: 正常运行',
                ].join('\n');
                await event.reply(statusText);
                return;
            }
            case 'update': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                await event.reply('⏳ 正在检查并更新 Chaite，请稍候...');
                try {
                    const result = await runSystemUpdate(process.cwd());
                    if (!result.hasUpdate) {
                        const detail = (result.log || '').trim();
                        await event.reply(`✅ 当前已是最新版本，无需更新！${detail ? `\n\n${detail}` : ''}`);
                        return;
                    }
                    const logPreview = (result.log || '').trim();
                    const summaryMsg = [
                        '🚀 Chaite 更新成功！',
                        logPreview ? `\n【更新详情】\n${logPreview}` : '',
                        '\n服务正在自动重启以加载新版本，请稍候...',
                    ].filter(Boolean).join('\n');
                    await event.reply(summaryMsg);
                    restartProcess(process.cwd(), 1500);
                }
                catch (err) {
                    console.error('[Runner] Error updating Chaite via command:', err);
                    await event.reply(`❌ 更新失败：${err?.message || String(err)}`);
                }
                return;
            }
            case 'restart': {
                if (!isMaster) {
                    await event.reply('❌ 权限不足：该指令仅管理员/主人可用。');
                    return;
                }
                await event.reply('🔄 正在平滑重启 Chaite 服务，请稍候...');
                restartProcess(process.cwd(), 1500);
                return;
            }
        }
    }
    // 4. Trigger & Preset Resolution
    let isTriggered = false;
    let matchedPreset = null;
    let triggerReason = '';
    // 4.0 Check Poke Trigger (戳一戳唤醒，仅限 poke 插件授权放行)
    if (event.isPoke && isSelfPoke && event._pokeAiTriggered) {
        isTriggered = true;
        triggerReason = 'poke_bot';
        const pokePresetId = event.presetId;
        if (pokePresetId) {
            try {
                matchedPreset = await storageCtx.presetManager.getInstance(pokePresetId);
            }
            catch (err) {
                console.warn('[Runner] Failed to load poke preset:', err.message);
            }
        }
    }
    const isPresetAllowed = (p) => {
        if (!p)
            return true;
        const gid = event.groupId ? String(event.groupId) : '';
        const uid = event.userId ? String(event.userId) : '';
        if (gid && Array.isArray(p.blackGroups) && p.blackGroups.map(String).includes(gid)) {
            return false;
        }
        if (gid && Array.isArray(p.whiteGroups) && p.whiteGroups.length > 0 && !p.whiteGroups.map(String).includes(gid)) {
            return false;
        }
        if (uid && Array.isArray(p.blackUsers) && p.blackUsers.map(String).includes(uid)) {
            return false;
        }
        if (uid && Array.isArray(p.whiteUsers) && p.whiteUsers.length > 0 && !p.whiteUsers.map(String).includes(uid)) {
            return false;
        }
        return true;
    };
    if (event.isPrivate) {
        isTriggered = true;
        triggerReason = 'private_chat';
    }
    // 4.1 Check Preset Prefix Match
    if (!isTriggered && currentText) {
        try {
            const allPresets = await storageCtx.presetManager.getAllPresets();
            const prefixItems = [];
            for (const p of allPresets) {
                if (!isPresetAllowed(p))
                    continue;
                const pfxs = [];
                if (Array.isArray(p.prefixes)) {
                    for (const item of p.prefixes) {
                        if (typeof item === 'string' && item.trim())
                            pfxs.push(item.trim());
                    }
                }
                if (pfxs.length === 0 && p.prefix && typeof p.prefix === 'string' && p.prefix.trim()) {
                    pfxs.push(p.prefix.trim());
                }
                const matchAnywhere = p.prefixAnywhere !== false;
                for (const pfx of pfxs) {
                    prefixItems.push({ prefix: pfx, preset: p, matchAnywhere });
                }
            }
            prefixItems.sort((a, b) => b.prefix.length - a.prefix.length);
            for (const item of prefixItems) {
                const isMatch = item.matchAnywhere ? currentText.includes(item.prefix) : currentText.startsWith(item.prefix);
                if (isMatch) {
                    isTriggered = true;
                    matchedPreset = item.preset;
                    triggerReason = `preset_prefix (${item.prefix}${item.matchAnywhere ? ' anywhere' : ''})`;
                    break;
                }
            }
        }
        catch (err) {
            console.warn('[Runner] Error querying presets for prefix match:', err.message);
        }
    }
    // 4.2 Check Bot Mention / At (严格遵循 enableAt 配置)
    if (!isTriggered) {
        const isAtEnabled = config.chat.enableAt === true;
        if (isAtEnabled && isAtBot) {
            isTriggered = true;
            triggerReason = 'at_bot';
            if (config.chat.atPresetId) {
                try {
                    matchedPreset = await storageCtx.presetManager.getInstance(config.chat.atPresetId);
                }
                catch (err) {
                    console.warn('[Runner] Failed to load atPresetId preset:', err.message);
                }
            }
        }
    }
    // 4.3 Check Random Auto Trigger Probability (群聊随机唤醒 / 自动插话，仅针对普通聊天消息)
    if (!isTriggered && event.isGroup && !event.isPoke && (!event.eventType || event.eventType === 'message')) {
        try {
            const allPresets = await storageCtx.presetManager.listInstances();
            for (const p of allPresets) {
                if (p.autoTriggerProbability && p.autoTriggerProbability > 0) {
                    if (Math.random() < p.autoTriggerProbability) {
                        isTriggered = true;
                        matchedPreset = p;
                        triggerReason = 'random_probability';
                        break;
                    }
                }
            }
        }
        catch (err) {
            console.warn('[Runner] Failed checking autoTriggerProbability:', err.message);
        }
    }
    // 4.4 指令前缀只由插件消费，不再作为对话触发词。对话唤醒仅认预设前缀、@ 触发或概率唤醒。
    if (!isTriggered) {
        return;
    }
    // 5. Execute Chaite Conversation Flow
    try {
        const chaite = Chaite.getInstance();
        const eMsg = {
            ...event,
            sender: {
                user_id: Number(event.userId),
                nickname: event.sender?.nickname,
                card: event.sender?.card,
            },
            group: event.groupId
                ? {
                    group_id: Number(event.groupId),
                }
                : undefined,
            reply: event.reply,
            callAction: event.callAction,
            client: event.client,
            raw: event.raw,
            isGroup: event.isGroup,
            groupId: event.groupId,
            userId: event.userId,
            group_id: event.groupId ? Number(event.groupId) : undefined,
            user_id: event.userId ? Number(event.userId) : undefined,
            sendForward: event.sendForward?.bind(event),
            getForwardMsg: event.getForwardMsg?.bind(event),
        };
        globalThis.lastChaiteEvent = eMsg;
        let preset = matchedPreset;
        if (!preset) {
            preset = await chaite.getUserModeSelector().getChatPreset(eMsg);
        }
        if (!isPresetAllowed(preset)) {
            return;
        }
        const isVisual = await isModelVisualCapable(preset);
        const currentImages = [];
        if (userMessage.content.some((c) => c.type === 'image')) {
            if (!isVisual) {
                const imageParts = userMessage.content.filter((c) => c.type === 'image');
                const refPlaceholders = imageParts
                    .map((img) => ` [图片 ref:${img.ref || 'image'}] `)
                    .join('');
                userMessage.content = userMessage.content.filter((c) => c.type !== 'image');
                const firstText = userMessage.content.find((c) => c.type === 'text');
                if (firstText) {
                    firstText.text += refPlaceholders;
                }
                else {
                    userMessage.content.push({ type: 'text', text: refPlaceholders });
                }
            }
            else {
                // 视觉模型：暂存当前发送的图片，稍后与上下文历史图片统一进行图文交错锚定
                currentImages.push(...userMessage.content.filter((c) => c.type === 'image'));
                userMessage.content = userMessage.content.filter((c) => c.type !== 'image');
            }
        }
        const targetPresetId = preset?.id || 'default';
        const conversationId = event.isGroup
            ? `conv_group_${event.groupId}_${event.userId}_${targetPresetId}`
            : `conv_private_${event.userId}_${targetPresetId}`;
        const effectiveToolCallLimit = preset?.sendMessageOption?.toolCallLimit || {
            maxConsecutiveCalls: config.llm?.maxConsecutiveCalls !== undefined ? Number(config.llm.maxConsecutiveCalls) : 10,
            maxConsecutiveIdenticalCalls: config.llm?.maxConsecutiveIdenticalCalls !== undefined ? Number(config.llm.maxConsecutiveIdenticalCalls) : 3,
        };
        const sendOptions = Object.assign({}, preset?.sendMessageOption || {}, {
            // 必须显式传递命中的预设：sendMessage 内部若拿不到 chatPreset，
            // 会回退到 userModeSelector 的默认预设（通常是第一个预设），
            // 导致前缀命中的预设只影响会话 ID/触发词，模型与系统提示词仍走默认预设。
            chatPreset: preset,
            conversationId,
            presetId: targetPresetId,
            customOptions: preset?.customOptions,
            toolCallLimit: effectiveToolCallLimit,
        });
        const isBym = preset?.isBymMode === true || preset?.presetMode === 'bym' || preset?.disableConversationContext === true;
        sendOptions.isBymMode = isBym;
        if (isBym) {
            sendOptions.conversationId = crypto.randomUUID();
            sendOptions.disableHistoryRead = true;
            sendOptions.disableHistorySave = true;
            sendOptions.stream = false;
        }
        if (chatOptions?.saveHistory === false) {
            sendOptions.disableHistorySave = true;
        }
        if (chatOptions?.tools && Array.isArray(chatOptions.tools)) {
            sendOptions.allowedToolNames = chatOptions.tools;
        }
        // 预拉取长期记忆（如果预设开启记忆）
        const isMemoryEnabled = Boolean(preset?.enableMemory || preset?.sendMessageOption?.enableMemory);
        let memoryBlock;
        if (isMemoryEnabled) {
            try {
                const memoryManager = chaite.getMemoryManager();
                if (memoryManager) {
                    const ctx = new ChaiteContext();
                    ctx.chaite = chaite;
                    ctx.setEvent(rawEvent);
                    ctx.setOptions(sendOptions);
                    memoryBlock = await memoryManager.getActiveProvider().injectContext(ctx, {
                        groupId: event.isGroup && event.groupId ? String(event.groupId) : undefined,
                        userId: event.userId ? String(event.userId) : undefined,
                    });
                }
            }
            catch (err) {
                console.warn('[Runner] Failed to fetch memory context:', err?.message || err);
            }
        }
        // 注入群聊环境与上下文 (Group Environment & History Stream)
        if (event.isGroup && event.groupId) {
            try {
                const contextParts = [];
                // ── 上下文置顶器 ──────────────────────────────────────────────────
                // 把本轮注入块（协议/流水/花名册/环境）放到「对话最前面」而不是塞在本轮
                // user 消息里：
                //   · 历史为空（新会话 / 伪人模式）→ 直接并入本轮 user 消息的头部；
                //   · 历史非空 → 并入历史首条 user 消息，避免出现连续两条 user（多数渠道不接受）；
                // 这样对话结构是 [user: 上下文 + 首句] [assistant] [user] ... [user: 附图 + 本轮发言]，
                // 稳定头部内容（协议/流水/花名册）置顶持续命中前缀缓存（KV Cache），
                // 而多模态附图直接附加在当前这轮提问的前方，确保多模态视觉模型在多轮对话中能够精准读取当前轮次的图片！
                // 写入 history 时仍由 persistMessage 剥掉注入块，只保留图片与用户真实发言。
                const installPrependContext = (headParts, currentVisualParts = []) => {
                    if (headParts.length === 0 && currentVisualParts.length === 0)
                        return;
                    hasInjectedContext = true;
                    let ctxAttachedToCurrent = false;
                    // 幂等防重判断：避免 Retry、Fallback 或工具调用递归轮次重复注入或丢失上下文
                    const isAlreadyInjectedHead = (msg) => {
                        if (!msg || !Array.isArray(msg.content))
                            return false;
                        return msg.content.some((p) => p?.type === 'text' && (String(p.text || '').startsWith('### 场景协议：') ||
                            String(p.text || '').startsWith('### 最近群聊发言流水记录：') ||
                            String(p.text || '').startsWith('### 当前群聊成员花名册：')));
                    };
                    const isAlreadyInjectedVisual = (msg) => {
                        if (!msg || !Array.isArray(msg.content))
                            return false;
                        return msg.content.some((p) => p?.type === 'text' && (String(p.text || '').startsWith('### 本轮会话附带的多模态图像索引') ||
                            String(p.text || '').startsWith('【下方附图 ')));
                    };
                    sendOptions.prependContext = (histories, current) => {
                        ctxAttachedToCurrent = false;
                        logPrependedParts = [];
                        if (!Array.isArray(histories) || histories.length === 0)
                            return;
                        // 注入前抓一份对话快照（历史 + 本轮发言），供操作日志渲染一问一答的
                        // <chat_history> 区块；注入块不属于对话上下文，不进这份快照。
                        if (logConversationMessages.length === 0) {
                            logConversationMessages = histories.map((m) => ({
                                role: String(m.role),
                                content: Array.isArray(m.content) ? [...m.content] : [],
                            }));
                        }
                        const clonedHead = headParts.map((p) => ({ ...p }));
                        const clonedVisual = currentVisualParts.map((p) => ({ ...p }));
                        logPrependedParts = [...clonedHead, ...clonedVisual];
                        // 列表里只有本轮这一条（无历史）：上下文、附图与发言统一并入当前消息
                        if (histories.length === 1 && (!current || histories[0] === current)) {
                            const target = current || histories[0];
                            const toPrepend = [];
                            if (!isAlreadyInjectedHead(target) && clonedHead.length > 0) {
                                toPrepend.push(...clonedHead);
                            }
                            if (!isAlreadyInjectedVisual(target) && clonedVisual.length > 0) {
                                toPrepend.push(...clonedVisual);
                            }
                            if (toPrepend.length > 0) {
                                target.content = [...toPrepend, ...(target.content || [])];
                            }
                            ctxAttachedToCurrent = true;
                            return;
                        }
                        // 已有历史：附图索引与图片必须挂载在当前提问轮次（最近的 user 消息）首部，绝不能塞入历史首条，
                        // 确保多模态大模型直接在当前问题中感知完整的附图输入与上下文图像！
                        if (clonedVisual.length > 0) {
                            let targetUserMsg = current;
                            if (!targetUserMsg && Array.isArray(histories)) {
                                for (let i = histories.length - 1; i >= 0; i--) {
                                    if (histories[i]?.role === 'user') {
                                        targetUserMsg = histories[i];
                                        break;
                                    }
                                }
                            }
                            if (targetUserMsg && Array.isArray(targetUserMsg.content) && !isAlreadyInjectedVisual(targetUserMsg)) {
                                targetUserMsg.content = [...clonedVisual, ...targetUserMsg.content];
                            }
                        }
                        // 静态头部协议、群聊流水与花名册合并进历史首条 user 消息
                        if (clonedHead.length > 0) {
                            const head = histories[0];
                            if (head && head.role === 'user' && Array.isArray(head.content)) {
                                if (!isAlreadyInjectedHead(head)) {
                                    head.content = [...clonedHead, ...head.content];
                                }
                            }
                            else if (!isAlreadyInjectedHead(head)) {
                                histories.unshift({
                                    id: crypto.randomUUID(),
                                    parentId: null,
                                    role: 'user',
                                    content: clonedHead,
                                });
                            }
                        }
                    };
                    if (!isBym) {
                        sendOptions.persistMessage = (msg) => {
                            if (!msg || !Array.isArray(msg.content))
                                return msg;
                            const cleanContent = msg.content.filter((part) => {
                                if (part.type === 'image')
                                    return true; // 真实图片资产始终持久化
                                if (part.type === 'text') {
                                    const txt = String(part.text || '');
                                    if (txt.startsWith('### 场景协议：') ||
                                        txt.startsWith('### 最近群聊发言流水记录：') ||
                                        txt.startsWith('### 当前群聊成员花名册：') ||
                                        txt.startsWith('### 长期记忆背景：') ||
                                        txt.startsWith('### 会话环境与时间：') ||
                                        txt.startsWith('### 本轮会话附带的多模态图像索引') ||
                                        txt.startsWith('【下方附图 ')) {
                                        return false;
                                    }
                                }
                                return true;
                            });
                            return { ...msg, content: cleanContent };
                        };
                    }
                };
                // 1. 构建当前会话环境元信息 (时间具体到秒、自身身份、主人列表、提问者、触发方式)
                const now = new Date();
                const shanghaiParts = new Intl.DateTimeFormat('zh-CN', {
                    timeZone: 'Asia/Shanghai',
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                    weekday: 'long',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                }).formatToParts(now);
                const pMap = {};
                for (const p of shanghaiParts) {
                    pMap[p.type] = p.value;
                }
                const hourNum = parseInt(pMap.hour || '0', 10);
                let periodStr = '深夜';
                if (hourNum >= 5 && hourNum < 8)
                    periodStr = '清晨';
                else if (hourNum >= 8 && hourNum < 11)
                    periodStr = '上午';
                else if (hourNum >= 11 && hourNum < 13)
                    periodStr = '中午';
                else if (hourNum >= 13 && hourNum < 18)
                    periodStr = '下午';
                else if (hourNum >= 18 && hourNum < 23)
                    periodStr = '晚上';
                else if (hourNum >= 0 && hourNum < 5)
                    periodStr = '凌晨';
                const cstTimeStr = `${pMap.year}年${pMap.month}月${pMap.day}日 ${pMap.weekday} ${pMap.hour}:${pMap.minute}:${pMap.second} (${periodStr}) [北京时间 CST/UTC+8]`;
                // ── 发言者时间戳/身份徽标：完整上下文与精简模式共用 ──────────────────
                const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
                    timeZone: 'Asia/Shanghai',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                });
                const currentMsgTime = timeFormatter.format(now);
                logCurrentMsgTime = currentMsgTime;
                const uidStr = String(event.userId);
                const isBotSelf = uidStr === String(config?.onebot?.botUin || '');
                let roleBadge = '';
                if (isBotSelf) {
                    roleBadge = '[机器人]';
                }
                else if (isStrictMaster) {
                    if (event.sender?.role === 'owner') {
                        roleBadge = '[群主/主人]';
                    }
                    else if (event.sender?.role === 'admin') {
                        roleBadge = '[群管/主人]';
                    }
                    else {
                        roleBadge = '[主人]';
                    }
                }
                else if (event.sender?.role === 'owner') {
                    roleBadge = '[群主]';
                }
                else if (event.sender?.role === 'admin') {
                    roleBadge = '[群管]';
                }
                const cleanCard = (event.sender?.card || '').replace(/[\s\u3000]+/g, ' ').trim();
                const cleanNick = (event.sender?.nickname || '').replace(/[\s\u3000]+/g, ' ').trim();
                let speakerName = cleanCard || cleanNick || (event.userId ? `QQ ${event.userId}` : '群友');
                speakerName = speakerName
                    .replace(/\r\n|\r|\n/g, ' ')
                    .replace(/\[(主人|群主|群管|群主\/主人|群管\/主人|机器人|Admin|Bot)\]/gi, '')
                    .trim() || (event.userId ? `QQ ${event.userId}` : '群友');
                const badgeStr = roleBadge ? ` ${roleBadge}` : '';
                // ── 上下文注入策略 ──────────────────────────────────────────────
                // 普通对话与伪人模式一样，**每轮都注入完整的静态上下文**（场景协议 + 流水 +
                // 花名册 + 环境）。这样模型每一轮都能看到当下群里在聊什么、都有谁。
                //
                // 之前之所以改成「只在会话起始注入一次」，是因为 user message 会被原样写入
                // history，每轮注入就在历史里堆 N 份流水快照（token 爆炸 + 时间线互相矛盾）。
                // 现在改为：发给模型的完整内容不变，但**持久化时剥掉注入块**（只保留本轮
                // 发言 + 附图），由 sendOptions.persistMessage 在 saveHistory 前裁剪。
                // 于是每轮请求都是「干净的历史对话 + 新鲜的完整上下文」，两全其美。
                const mastersList = [];
                for (const m of effectiveMasters) {
                    if (!mastersList.includes(String(m))) {
                        mastersList.push(String(m));
                    }
                }
                const mastersStr = mastersList.length > 0 ? mastersList.join(', ') : '无配置';
                let triggerWay = '常规对话';
                let interactMode = '对话响应（结合当前发言者的意图与话题做出针对性回应）';
                if (triggerReason === 'poke_bot') {
                    triggerWay = '戳一戳唤醒 (对方在群里戳了你)';
                    interactMode = '戳一戳互动响应（对方刚刚在群里戳了你，请结合当前群聊流水、上下文氛围及你的人设做出活泼自然、符合角色性格的反应，不必生硬解释）';
                }
                else if (triggerReason === 'random_probability') {
                    triggerWay = '随机唤醒 (自动插话)';
                    interactMode = '自然接梗/插话（群友未主动呼叫，无需刻意单点回复最后一人；可就近期话题发表看法、吐槽、接梗，表现得像正在看群的真实群友）';
                }
                else if (triggerReason === 'at_bot') {
                    triggerWay = '@你提问';
                }
                else if (triggerReason?.startsWith('preset_prefix')) {
                    const rawMatch = triggerReason.match(/\((.*?)(?:\s+anywhere)?\)/);
                    const matchedPrefix = rawMatch ? rawMatch[1] : (preset?.prefix || '');
                    const presetName = preset?.name || '默认预设';
                    triggerWay = `命中预设触发词 "${matchedPrefix}" (激活预设: ${presetName})`;
                }
                else if (triggerReason) {
                    triggerWay = triggerReason;
                }
                const senderCard = event.sender?.card ? ` (群名片: "${event.sender.card}")` : '';
                const senderNick = event.sender?.nickname ? ` (昵称: "${event.sender.nickname}")` : '';
                const senderStr = `QQ ${event.userId}${senderCard}${senderNick}`;
                const envLines = [
                    '### 当前群聊会话环境与时间：',
                    '<chat_environment>',
                    `- 会话场景: QQ 群聊 (群号: ${event.groupId})`,
                    `- 当前时间: ${cstTimeStr}`,
                    `- 你的身份: QQ ${botUin || '未知'}`,
                    `- 当前激活预设: ${preset?.name || '默认预设'}`,
                    `- 管理员/主人: QQ ${mastersStr}`,
                    `- 当前发言者: ${senderStr}`,
                    `- 触发方式: ${triggerWay}`,
                    `- 互动模式: ${interactMode}`,
                    '</chat_environment>',
                ];
                const envPart = {
                    type: 'text',
                    text: envLines.join('\n'),
                };
                // 2. 注入群聊上下文流水与花名册
                const presetGroupCtxSetting = preset?.groupContext || 'use_system';
                const shouldInjectGroupContext = presetGroupCtxSetting === 'enabled'
                    || (presetGroupCtxSetting === 'use_system' && config.llm?.enableGroupContext !== false);
                if (shouldInjectGroupContext) {
                    const pAny = preset;
                    const groupContextResult = await groupHistoryBuffer.buildContext(event.groupId, {
                        minMessages: Number(pAny?.groupContextMinMessages) || config.groupContext?.minMessages || 20,
                        minTokens: Number(pAny?.groupContextMinTokens) || config.groupContext?.minTokens || 2000,
                        maxMessages: Number(pAny?.groupContextMaxMessages) || config.groupContext?.maxMessages || 100,
                        maxTokens: Number(pAny?.groupContextMaxTokens) || config.groupContext?.maxTokens || 10000,
                        enableRichCards: config.groupContext?.enableRichCards ?? true,
                        enableForwardParse: config.groupContext?.enableForwardParse ?? true,
                        maxForwardMessages: config.groupContext?.maxForwardMessages ?? 15,
                        currentSender: {
                            userId: event.userId,
                            nickname: event.sender?.nickname,
                            card: event.sender?.card,
                            role: event.sender?.role,
                            title: event.sender?.title,
                            level: event.sender?.level,
                        },
                        masterUsers: effectiveMasters,
                        // 流水行保留流动序号（[#N 12:36]）：普通对话与伪人模式结构完全一致，
                        // 且序号供虚拟短引用定位
                        includeSeqIndex: true,
                    }, recordedCurrentMessageId, onebotAdapter);
                    if (groupContextResult) {
                        const { membersBlock, messagesBlock, recentImageRefs } = groupContextResult;
                        if (!messagesBlock && config.logging?.enabled !== false) {
                            console.warn(`[Runner] Group context stream is empty for group ${event.groupId} ` +
                                `(buffer=${groupHistoryBuffer.getBufferCount(event.groupId)}, ` +
                                `currentMessageRecorded=${groupContextResult.includesCurrentMessage})`);
                        }
                        const visualAttachments = [];
                        // 1. 若当前模型具备视觉能力，收集并解析群历史图片
                        if (isVisual && recentImageRefs && recentImageRefs.length > 0) {
                            const maxRecentImages = config.vision?.maxRecentImages ?? 3;
                            if (maxRecentImages > 0) {
                                const imagesToFetch = recentImageRefs.slice(-maxRecentImages);
                                for (const ref of imagesToFetch) {
                                    try {
                                        const resolved = await mediaRefStore.resolveImage(ref, onebotAdapter, { compress: true });
                                        if (resolved?.base64) {
                                            const refMeta = mediaRefStore.get(ref);
                                            let senderNote = '';
                                            if (refMeta?.senderId) {
                                                senderNote = ` (由 QQ ${refMeta.senderId} 发送)`;
                                            }
                                            visualAttachments.push({
                                                seq: visualAttachments.length + 1,
                                                desc: `群聊发言流水记录中的 [图片 ref:${ref}]`,
                                                detail: `对应群聊发言流水记录中的 [图片 ref:${ref}]${senderNote}`,
                                                mimeType: resolved.mimeType || 'image/jpeg',
                                                base64: resolved.base64,
                                            });
                                        }
                                    }
                                    catch (imgErr) {
                                        console.warn(`[Runner] Failed to resolve group context image ${ref}:`, imgErr?.message || imgErr);
                                    }
                                }
                            }
                        }
                        // 2. 将提问者当前轮次直接发送的图片加入待发送列表
                        if (isVisual && currentImages.length > 0) {
                            for (const img of currentImages) {
                                const refTag = img.ref ? ` [图片 ref:${img.ref}]` : '';
                                visualAttachments.push({
                                    seq: visualAttachments.length + 1,
                                    desc: `当前提问者最新发送的图片${refTag}`,
                                    detail: `对应当前提问者最新发送的图片${refTag}`,
                                    mimeType: img.mimeType || 'image/jpeg',
                                    base64: img.image,
                                });
                            }
                        }
                        // 2.5 解析提问者本轮是否带有引用回复（双轨解析：流水内 #N vs 远古历史引用）
                        let callerQuotePrefix = '';
                        const callerQuotedImages = [];
                        let rawReplyId = undefined;
                        if (rawEvent) {
                            const rawSegments = Array.isArray(rawEvent.message)
                                ? rawEvent.message
                                : (typeof rawEvent.raw_message === 'string' ? parseCqMessageToSegments(rawEvent.raw_message) : []);
                            const repSeg = rawSegments.find((s) => s.type === 'reply');
                            if (repSeg) {
                                rawReplyId = repSeg.data?.id || repSeg.data?.message_id;
                            }
                            else if (typeof rawEvent.raw_message === 'string') {
                                const cqMatch = rawEvent.raw_message.match(/\[CQ:reply,id=(\d+)\]/);
                                if (cqMatch)
                                    rawReplyId = cqMatch[1];
                            }
                        }
                        if (rawReplyId) {
                            const cachedSlice = groupMessageRefStore.getMessages(event.groupId);
                            const target = cachedSlice.find((m) => String(m.messageId) === String(rawReplyId));
                            if (target) {
                                const targetAuthor = target.card || target.nickname || `QQ ${target.userId}`;
                                callerQuotePrefix = `(回复 #${target.seq} @${targetAuthor}) `;
                            }
                            else {
                                const qRes = await groupHistoryBuffer.resolveQuotePrefix(event.groupId, rawReplyId, onebotAdapter);
                                if (qRes.prefix)
                                    callerQuotePrefix = `${qRes.prefix} `;
                                if (qRes.newImageRefs && qRes.newImageRefs.length > 0) {
                                    callerQuotedImages.push(...qRes.newImageRefs);
                                }
                            }
                        }
                        // 若当前模型具备视觉能力，将被引用的远古图片一并注入模型视野
                        if (isVisual && callerQuotedImages.length > 0) {
                            for (const ref of callerQuotedImages) {
                                try {
                                    const resolved = await mediaRefStore.resolveImage(ref, onebotAdapter, { compress: true });
                                    if (resolved?.base64) {
                                        visualAttachments.push({
                                            seq: visualAttachments.length + 1,
                                            desc: `提问者回复引用的历史图片 [图片 ref:${ref}]`,
                                            detail: `对应提问者回复引用的历史图片 [图片 ref:${ref}]`,
                                            mimeType: resolved.mimeType || 'image/jpeg',
                                            base64: resolved.base64,
                                        });
                                    }
                                }
                                catch { }
                            }
                        }
                        // 0. 注入静态场景协议说明（作为前缀基石，稳定命中 KV Cache）
                        const protocolLines = [
                            '### 场景协议：',
                            '当前会话为 QQ 群聊。下方按顺序包含：',
                            '1. <group_messages>: 近期群聊发言流水记录（仅供理解当下话题语境与历史背景）；',
                            '2. <chat_members>: 当前群聊成员花名册（包含群友名片、身份与头衔等元数据）；',
                        ];
                        let orderIdx = 3;
                        if (isMemoryEnabled) {
                            // 协议头保持静态：无论本轮是否有命中记忆都固定说明，避免增删协议行击穿下方 <group_messages> 前缀缓存
                            protocolLines.push(`${orderIdx++}. <long_term_memory>: 长期事实记忆（若存在，包含本群共享常识与当前发言者的个人偏好/事实）；`);
                        }
                        protocolLines.push(`${orderIdx++}. <chat_environment>: 动态会话环境与当前时间。`);
                        protocolLines.push('请遵守以下核心理解规范：');
                        protocolLines.push(`- [时空基准准则]：当前所处年份为 ${pMap.year} 年。下方 <chat_environment> 中标注的「当前时间」是物理世界的唯一绝对事实基准（Ground Truth），优先级绝对高于任何预训练截断知识。严禁在搜索关键词（如 web_search）或时间推理中误用过时的训练截断年份（如 2023、2024）；凡涉及“今年/近期/最新/当下”等，基准年份均锁定为 ${pMap.year} 年；凡涉及“今天/明天/昨天/几点/刚刚”等，必须严格以此时间作为锚点进行相对计算。`);
                        protocolLines.push('- [引用与回复识别规范]：发言行首若带有「(回复 #N @某人)」表示直接回复上方流水中序号为 #N 的发言，请结合该序号语境理解；若带有「(引用历史 @某人: "...")」表示引用了超出近期流水窗口的历史消息，括号内为其文本摘要或多媒体附件（如 [图片 ref:...]、[文件: ...] 等）。');
                        protocolLines.push('- [多预设同号隔离规范]：本框架支持在同一个机器人 QQ 号下通过不同触发关键词激活不同的角色预设。<group_messages> 流水中标注为 [机器人] 的历史发言，可能由其他角色预设在之前的轮次生成，其口吻、自称或性格未必与你当前激活的预设一致。请仅将其视为群聊历史语境，严禁模仿或沿用其他预设的口癖与风格，始终严格以你当前 System Prompt 设定及下方 <chat_environment> 中「当前激活预设」的身份回应。');
                        if (isMemoryEnabled) {
                            protocolLines.push('- [长期记忆维护规范]：本群共享记忆与当前发言人记忆已自动注入下方 <long_term_memory>（若标注暂无记录即确为空，切勿再调用 get_memories 空查；仅查询其他群友个人记忆时才需调用 get_memories 并传入对方 QQ 号，查无记录亦不可重复调用）。日常聊天中，若群友自然透露值得跨天保留的稳定事实（如个人偏好、身份/外号、常用设备/所在城市、长期兴趣/忌讳，或本群约定/长期群梗），请顺手静默调用 remember 记录；切勿记录一次性闲聊或临时琐事，且绝不在回复中提及任何记忆操作。');
                        }
                        protocolLines.push('请严格保持你预设的角色人设与口吻，结合群聊上下文与环境中的触发方式做出真实群友般的自然回应。');
                        contextParts.push({
                            type: 'text',
                            text: protocolLines.join('\n'),
                        });
                        // 1. 先推入大体积、相对稳定的历史流水，最大化提升大模型 KV Cache Prefix Caching 命中率
                        if (messagesBlock) {
                            contextParts.push({
                                type: 'text',
                                text: `### 最近群聊发言流水记录：\n${messagesBlock}`,
                            });
                        }
                        // 2. 推入群聊成员花名册（后置于流水，新人冒泡发言不击穿前序流水的 KV 缓存）
                        if (membersBlock) {
                            contextParts.push({
                                type: 'text',
                                text: `### 当前群聊成员花名册：\n${membersBlock}`,
                            });
                        }
                        // 2.5 推入长期事实记忆（紧随花名册后置，不侵入 System Prompt，不击穿流水 KV Cache）
                        if (isMemoryEnabled && memoryBlock) {
                            contextParts.push({
                                type: 'text',
                                text: `### 长期记忆背景：\n${memoryBlock}`,
                            });
                        }
                        // 3. 紧接着推入本轮动态的会话环境与时间戳（后置下移，避免每秒变化的时间戳击穿头部缓存）
                        contextParts.push(envPart);
                        // 4. 多模态附图索引 + 图文交错的视觉素材（独立为 visualParts，直接挂载到当前轮次发言前）
                        const visualParts = [];
                        if (visualAttachments.length > 0) {
                            const imageIndexLines = visualAttachments.map((att) => `- 附图 ${att.seq}: ${att.detail}`);
                            visualParts.push({
                                type: 'text',
                                text: `### 本轮会话附带的多模态图像索引（按顺序严格对应紧随其后的图文交错附图）：\n<attached_images>\n${imageIndexLines.join('\n')}\n</attached_images>`,
                            });
                            for (const att of visualAttachments) {
                                visualParts.push({
                                    type: 'text',
                                    text: `【下方附图 ${att.seq} 对应 ${att.desc}】：\n`,
                                });
                                visualParts.push({
                                    type: 'image',
                                    mimeType: att.mimeType,
                                    image: att.base64,
                                });
                            }
                        }
                        // 提取提问者原始的用户消息部件（保持原样，避免被伪造/注入人造前缀）
                        const originalUserParts = [...userMessage.content];
                        userMessage.content = [];
                        // 构建提问者真实输入：
                        //   · 普通对话：[HH:mm] 发送者(身份): 内容 —— 刻意不带流水序号。序号是相对
                        //     「当前这批流水」算出来的，流水刷新换批后就失去意义；对话上下文（历史）
                        //     里存着的序号更是永远对不上新流水，所以对话侧与群聊流水彻底切割。
                        //   · 伪人模式：[#N HH:mm] ... —— 依赖流水序号做短引用定位，保持不变。
                        const currentSeq = (groupContextResult?.messageCount || 0) + 1;
                        const seqPrefix = isBym ? `#${currentSeq} ` : '';
                        const curCardChangeNote = groupContextResult?.currentSenderCardChangeNote || '';
                        const speakerHeader = `[${seqPrefix}${currentMsgTime}] ${speakerName}${badgeStr}${curCardChangeNote}: ${callerQuotePrefix}`;
                        // 流水里已经带上本轮消息（缓冲池里没有别的发言）时，末尾不再重复一次带头部的同一句
                        const tailHeader = groupContextResult?.includesCurrentMessage ? '' : speakerHeader;
                        // 注册当前消息至短期虚拟引用池，便于后续多轮对话或工具通过序号精准定位
                        groupMessageRefStore.appendMessage(String(event.groupId), {
                            seq: currentSeq,
                            messageId: event.messageId,
                            userId: String(event.userId),
                            rawTime: Math.floor(Date.now() / 1000),
                            timeStr: currentMsgTime,
                            nickname: event.sender?.nickname,
                            card: event.sender?.card,
                            role: event.sender?.role,
                            text: currentText,
                            imageRefs: currentImages.map((img) => img.ref).filter(Boolean),
                        });
                        const firstTextIndex = originalUserParts.findIndex((p) => p.type === 'text');
                        if (firstTextIndex >= 0) {
                            if (tailHeader) {
                                const originText = originalUserParts[firstTextIndex].text || '';
                                originalUserParts[firstTextIndex] = {
                                    type: 'text',
                                    text: `${tailHeader}${originText}`,
                                };
                            }
                        }
                        else if (tailHeader) {
                            originalUserParts.unshift({
                                type: 'text',
                                text: tailHeader,
                            });
                        }
                        if (originalUserParts.length > 0) {
                            userMessage.content.push(...originalUserParts);
                        }
                        // ── 持久化裁剪 + 上下文置顶与当前轮次附图挂载 ─────────────────
                        // 文本上下文（协议/流水/花名册/环境）置顶历史首条利于 KV 缓存；
                        // 视觉附图（visualParts）直接挂载至当前轮次提问前，多轮对话中让大模型直面当前图像素材！
                        installPrependContext(contextParts, visualParts);
                    }
                }
                else {
                    // 未启用群聊历史上下文时，直接注入记忆、基础会话环境与当前轮次附图
                    if (isMemoryEnabled && memoryBlock) {
                        contextParts.push({
                            type: 'text',
                            text: `### 长期记忆背景：\n${memoryBlock}`,
                        });
                    }
                    contextParts.push(envPart);
                    const visualParts = [];
                    if (isVisual && currentImages.length > 0) {
                        currentImages.forEach((img, i) => {
                            const refTag = img.ref ? ` [图片 ref:${img.ref}]` : '';
                            visualParts.push({
                                type: 'text',
                                text: `【下方附图 ${i + 1} 对应 当前提问者最新发送的图片${refTag}】：\n`,
                            });
                            visualParts.push({
                                type: 'image',
                                mimeType: img.mimeType || 'image/jpeg',
                                image: img.image,
                            });
                        });
                    }
                    // 同上：注入块置顶，且不落库
                    installPrependContext(contextParts, visualParts);
                }
            }
            catch (err) {
                console.warn('[Runner] Failed to build group context:', err?.message || err);
            }
        }
        else if (!event.isGroup) {
            if (isVisual && currentImages.length > 0) {
                for (const img of currentImages) {
                    if (img.ref) {
                        userMessage.content.push({
                            type: 'text',
                            text: `[图片 ref:${img.ref}]`,
                        });
                    }
                    userMessage.content.push({
                        type: 'image',
                        mimeType: img.mimeType || 'image/jpeg',
                        image: img.image,
                    });
                }
            }
            if (isMemoryEnabled && memoryBlock) {
                userMessage.content.unshift({
                    type: 'text',
                    text: `### 长期记忆背景：\n${memoryBlock}`,
                });
                // 私聊的长期记忆同样是「本轮临时注入」，不落库，避免每轮堆一份
                sendOptions.persistMessage = (msg) => {
                    if (!msg || !Array.isArray(msg.content))
                        return msg;
                    return {
                        ...msg,
                        content: msg.content.filter((p) => !(p.type === 'text' && String(p.text).startsWith('### 长期记忆背景：'))),
                    };
                };
            }
        }
        // Skill intent matching & dynamic activation
        const skillRegistry = chaite.getSkillRegistry();
        if (skillRegistry && !sendOptions.skillName) {
            try {
                const matchedSkill = await skillRegistry.matchSkill(currentText, {
                    userId: event.userId,
                    groupId: event.groupId,
                    isGroup: event.isGroup,
                    presetId: targetPresetId,
                    messageText: currentText,
                    event,
                });
                const allowedSkills = sendOptions.enabledSkills;
                if (matchedSkill && (!allowedSkills?.length || allowedSkills.includes(matchedSkill.id))) {
                    sendOptions.skillName = matchedSkill.id;
                    if (config.logging?.enabled !== false) {
                        console.log(`[Runner] Activated skill "${matchedSkill.id}" (${matchedSkill.frontmatter.name}) for user ${event.userId}`);
                    }
                }
            }
            catch (err) {
                console.warn('[Runner] Failed to match skill:', err?.message || err);
            }
        }
        // Resolve images in history window
        if (Array.isArray(sendOptions.historyMessages)) {
            for (const hMsg of sendOptions.historyMessages) {
                if (!Array.isArray(hMsg.content))
                    continue;
                for (const part of hMsg.content) {
                    if (part.type === 'text' && typeof part.text === 'string') {
                        const refMatches = Array.from(part.text.matchAll(/\[图片 ref:([a-zA-Z0-9_\-\.]+)\]/g));
                        for (const match of refMatches) {
                            const ref = match[1];
                            try {
                                const resolved = await mediaRefStore.resolveImage(ref, onebotAdapter, { compress: true });
                                if (resolved && (resolved.base64 || resolved.dataUrl)) {
                                    hMsg.content.push({
                                        type: 'image',
                                        mimeType: resolved.mimeType || 'image/jpeg',
                                        data: resolved.base64 || resolved.dataUrl?.split(',')[1],
                                    });
                                }
                            }
                            catch (e) {
                                console.warn(`[Runner] Failed to resolve historical image ref ${ref}:`, e.message);
                            }
                        }
                    }
                }
            }
        }
        // 空消息兜底：卡片/表情/戳一戳等消息转换后可能既没有文本也没有图片
        // （content 为空数组），直接请求模型必然抛「OpenAI 请求没有可发送的消息」，
        // 还会把面板的错误率刷到很高。这类请求本身没有意义，直接跳过并给用户提示。
        const hasSendableContent = Array.isArray(userMessage.content) && userMessage.content.some((part) => {
            if (!part)
                return false;
            if (part.type === 'text')
                return typeof part.text === 'string' && part.text.trim().length > 0;
            return part.type === 'image' || part.type === 'audio' || part.type === 'file';
        });
        if (!hasSendableContent && !hasInjectedContext) {
            console.warn(`[Runner] 跳过空消息请求 (user=${event.userId}, preset=${targetPresetId || '-'})`);
            try {
                await event.reply('这条消息里没有可识别的文字或图片，我先跳过啦。');
            }
            catch { }
            return;
        }
        const startTime = Date.now();
        let response = null;
        let errorCaught = null;
        try {
            response = await chaite.sendMessage(userMessage, eMsg, sendOptions);
        }
        catch (sendErr) {
            errorCaught = sendErr;
            throw sendErr;
        }
        finally {
            const durationMs = Date.now() - startTime;
            if (config.logging?.enabled !== false && storageCtx.operationLogManager) {
                try {
                    const respText = response?.contents
                        ? response.contents.map((c) => c.text || c.reasoning || '').join(' ')
                        : '';
                    const inTok = response?.usage?.promptTokens ?? response?.usage?.inputTokens ?? response?.usage?.prompt_tokens ?? 0;
                    const outTok = response?.usage?.completionTokens ?? response?.usage?.outputTokens ?? response?.usage?.completion_tokens ?? 0;
                    const totalTok = response?.usage?.totalTokens ?? (inTok + outTok);
                    const reasonTok = response?.usage?.reasoningTokens ?? 0;
                    let chanName = response?.channelName;
                    let chanId = response?.channelId || preset?.sendMessageOption?.channelId;
                    const userText = currentText || (userMessage?.content?.filter((c) => c.type === "text").map((c) => c.text).join(" ") || "User message");
                    const shortUser = userText.length > 50 ? userText.slice(0, 47) + "..." : userText;
                    const shortResp = respText.length > 50 ? respText.slice(0, 47) + "..." : respText;
                    const summary = errorCaught
                        ? `${shortUser} -> [Error] ${errorCaught.message || "Execution failed"}`
                        : `${shortUser} -> ${shortResp || "OK"}`;
                    // 日志落库脱敏：剥离多模态 Base64 大图数据，避免单条 payload 膨胀为几 MB 拖垮数据库与内存
                    const sanitizeForLog = (data, depth = 0) => {
                        if (depth > 6 || data == null)
                            return data;
                        if (typeof data === 'string') {
                            if (data.length > 500 && /^[A-Za-z0-9+/=\r\n\s]+$/.test(data.slice(0, 100))) {
                                return `[base64 data (${data.length} chars)]`;
                            }
                            return data;
                        }
                        if (Array.isArray(data)) {
                            return data.map(item => sanitizeForLog(item, depth + 1));
                        }
                        if (typeof data === 'object') {
                            if (data.type === 'image' && typeof data.image === 'string' && data.image.length > 200) {
                                return {
                                    ...data,
                                    image: `[base64 image (${data.mimeType || 'unknown'}): ${data.image.length} chars]`,
                                };
                            }
                            if (data.inlineData && typeof data.inlineData.data === 'string' && data.inlineData.data.length > 200) {
                                return {
                                    ...data,
                                    inlineData: {
                                        ...data.inlineData,
                                        data: `[base64 inlineData (${data.inlineData.mimeType || 'unknown'}): ${data.inlineData.data.length} chars]`,
                                    },
                                };
                            }
                            const result = {};
                            for (const [k, v] of Object.entries(data)) {
                                result[k] = sanitizeForLog(v, depth + 1);
                            }
                            return result;
                        }
                        return data;
                    };
                    // 清理记录到日志的 Options，剔除下划线私有内部状态与重复项（如嵌套的 chatPreset）
                    const cleanOptionsForLog = (opts) => {
                        if (!opts || typeof opts !== "object")
                            return {};
                        const res = {};
                        for (const [k, v] of Object.entries(opts)) {
                            if (k.startsWith("_") || k === "chatPreset")
                                continue;
                            if (k === "customOptions" && v && typeof v === "object") {
                                const sub = {};
                                for (const [sk, sv] of Object.entries(v)) {
                                    if (!sk.startsWith("_") && opts[sk] === undefined) {
                                        sub[sk] = sv;
                                    }
                                }
                                if (Object.keys(sub).length > 0)
                                    res.customOptions = sub;
                                continue;
                            }
                            if (k === "model" && typeof v === "string" && v.includes("/")) {
                                res[k] = v.slice(v.indexOf("/") + 1).trim();
                                continue;
                            }
                            res[k] = v;
                        }
                        return res;
                    };
                    const respParams = {
                        id: response?.id,
                        model: response?.model,
                        finishReason: response?.finishReason || response?.candidates?.[0]?.finishReason,
                        usage: response?.usage,
                        toolCalls: response?.toolCalls,
                        channelId: chanId,
                        channelName: chanName,
                    };
                    const rawPresetModel = preset?.sendMessageOption?.model;
                    const cleanPresetModel = rawPresetModel && rawPresetModel.includes("/")
                        ? rawPresetModel.slice(rawPresetModel.indexOf("/") + 1).trim()
                        : rawPresetModel;
                    // 日志展示用：把本轮对话（历史 + 本轮发言）渲染成一问一答区块，与群聊流水切割。
                    // 伪人模式不读历史、不落库，每轮都是独立会话，没有「对话上下文」可言，不生成该区块。
                    const chatHistoryText = (isBym || sendOptions.disableHistoryRead === true) ? null : buildChatHistoryBlock(logConversationMessages.length > 0
                        ? logConversationMessages
                        : [{
                                role: 'user',
                                content: Array.isArray(userMessage.content) ? userMessage.content : [],
                            }], {
                        fallbackTime: logCurrentMsgTime,
                        botLabel: preset?.name ? `${preset.name} [机器人]` : '机器人',
                    });
                    storageCtx.operationLogManager.addSync({
                        type: "llm.call",
                        level: errorCaught ? "error" : "info",
                        summary,
                        detail: errorCaught ? (errorCaught.stack || errorCaught.message) : undefined,
                        userId: String(event.userId),
                        groupId: event.groupId ? String(event.groupId) : undefined,
                        channelId: chanId,
                        channelName: chanName,
                        model: response?.model || cleanPresetModel || "(default)",
                        presetId: preset?.id,
                        presetName: preset?.name,
                        skillName: sendOptions.skillName,
                        durationMs,
                        inputTokens: inTok,
                        outputTokens: outTok,
                        totalTokens: totalTok,
                        reasoningTokens: reasonTok,
                        metadata: {
                            triggerType: isBym ? "bym_mode" : (preset?.prefix ? `preset_prefix (${preset.prefix})` : "direct_chat"),
                            isBymMode: isBym,
                            status: errorCaught ? 500 : 200,
                            rawRequest: sanitizeForLog(response?.rawRequest),
                            rawResponse: sanitizeForLog(response?.rawResponse),
                            requestPayload: sanitizeForLog({
                                // 日志新展示区块：把本轮实际送出的对话（历史 + 本轮发言）渲染成一问一答的
                                // <chat_history>；群聊流水/花名册/环境属于注入块，不在这块里（完整报文见原始请求）
                                chatHistoryText,
                                // 日志要还原「模型本轮实际看到的输入」：上下文并入历史首条时，
                                // 它不在 userMessage.content 里，这里补回来（并入本轮时不能再补，否则重复）
                                userMessage: logPrependedParts.length > 0
                                    ? {
                                        ...userMessage,
                                        content: [...logPrependedParts, ...(Array.isArray(userMessage.content) ? userMessage.content : [])],
                                    }
                                    : userMessage,
                                sendOptions: cleanOptionsForLog(sendOptions),
                            }),
                            responsePayload: errorCaught ? null : sanitizeForLog({
                                contents: response?.contents,
                                usage: response?.usage,
                                model: response?.model,
                                toolCalls: response?.toolCalls,
                                finishReason: response?.finishReason,
                                params: respParams,
                            }),
                            error: errorCaught ? {
                                message: errorCaught.message,
                                stack: errorCaught.stack,
                            } : null,
                        },
                    });
                }
                catch { }
            }
        }
        // 6. Send formatted packets
        const shouldOutputThinking = preset?.showThinking === true ||
            preset?.sendMessageOption?.showThinking === true;
        const reasoningParts = response?.contents?.filter((c) => c.type === 'reasoning') || [];
        const reasoningText = reasoningParts.map((c) => c.text || '').join('').trim();
        if (shouldOutputThinking && reasoningText) {
            try {
                const botName = preset?.name || 'Bot';
                const curBotUin = config.onebot?.botUin || botUin || 10001000;
                const chunkSize = 1500;
                const nodes = [];
                for (let i = 0; i < reasoningText.length; i += chunkSize) {
                    const slice = reasoningText.slice(i, i + chunkSize);
                    nodes.push({
                        type: 'node',
                        data: {
                            name: `${botName} 思考过程`,
                            uin: curBotUin,
                            content: [
                                { type: 'text', data: { text: slice } },
                            ],
                        },
                    });
                }
                if (onebotAdapter && typeof onebotAdapter.sendForwardMsg === 'function') {
                    await onebotAdapter.sendForwardMsg({
                        message_type: rawEvent.message_type,
                        group_id: rawEvent.group_id,
                        user_id: rawEvent.user_id,
                        messages: nodes,
                    });
                }
                else if (onebotAdapter?.callAction) {
                    const isGroup = rawEvent.message_type === 'group' && rawEvent.group_id;
                    const action = isGroup ? 'send_group_forward_msg' : 'send_private_forward_msg';
                    const payload = isGroup
                        ? { group_id: rawEvent.group_id, messages: nodes }
                        : { user_id: rawEvent.user_id, messages: nodes };
                    try {
                        await onebotAdapter.callAction(action, payload);
                    }
                    catch {
                        await onebotAdapter.callAction('send_forward_msg', {
                            message_type: rawEvent.message_type,
                            group_id: rawEvent.group_id,
                            user_id: rawEvent.user_id,
                            messages: nodes,
                        });
                    }
                }
                else {
                    await event.reply({ text: `💭 思考过程:\n${reasoningText}`, reply: false });
                }
                await new Promise((r) => setTimeout(r, 200));
            }
            catch (fwdErr) {
                console.warn('[Runner] Failed to send forward reasoning message:', fwdErr.message);
            }
        }
        const shouldQuote = preset?.quoteReply === true;
        const replyId = shouldQuote ? rawEvent.message_id : undefined;
        const packets = formatModelResponse(response, replyId, config.chat.maxMessageLength, shouldOutputThinking && Boolean(reasoningText));
        if (chatOptions?.autoReply === false) {
            // 插件要求自行接管回复
        }
        else if (onebotAdapter?.callAction) {
            for (const packet of packets) {
                if (packet.length === 0)
                    continue;
                await onebotAdapter.callAction('send_msg', {
                    message_type: rawEvent.message_type,
                    group_id: rawEvent.group_id,
                    user_id: rawEvent.user_id,
                    message: packet,
                });
                await new Promise((r) => setTimeout(r, 200));
            }
        }
        else {
            const respText = response?.contents?.map((c) => c.text || '').join('') || '';
            await event.reply({ text: respText, reply: shouldQuote });
        }
        // Record Bot reply into rolling buffer (群聊普通消息、戳一戳及插件调度回复均统一记入流水)
        const botReplyText = response?.contents
            ?.filter((c) => c.type === 'text')
            ?.map((c) => c.text)
            ?.join('\n');
        const recordGroupId = event.groupId || rawEvent.group_id;
        if (recordGroupId && botReplyText) {
            groupHistoryBuffer.recordBotMessage(recordGroupId, {
                botUin: config.onebot?.botUin || botUin,
                name: preset?.name || 'Bot',
                text: botReplyText,
                messageId: response?.id,
            });
        }
        return response;
    }
    catch (err) {
        console.error('[Runner] Failed to send message to Chaite:', err.message);
        if (err.message && err.message.includes('No available channels')) {
            const tip = '⚠️ Chaite 尚未配置可用模型渠道，请前往 Web 控制台配置模型 API 渠道。';
            await event.reply(tip);
        }
        else {
            await event.reply(`⚠️ 请求处理失败: ${err.message}`);
        }
    }
}
export * from './core/index.js';
export * from './config.js';
export * from './storage.js';
export * from './server.js';
export * from './plugin/index.js';
export { CHAITE_COMMANDS, matchChaiteCommand, buildHelpText } from './commands.js';
export { groupHistoryBuffer, groupMessageRefStore };
/**
 * 幂等的 bootstrap：全进程只执行一次。
 *
 * 去重标志必须挂在 globalThis 上而不是模块级变量：当 chaite 以依赖形式
 * 嵌入宿主（如 Yunzai）时，PluginManager 会对宿主插件目录做影子拷贝
 * （plugins/.cache/runtime/<id>/<ts>/）再 import，每份影子副本都是独立的
 * 模块实例，模块级标志会被绕过，导致 bootstrap → loadAll → 影子拷贝 →
 * 再次 bootstrap 的无限递归（表现为反复 "Starting Chaite" / EADDRINUSE）。
 */
export function bootstrap() {
    const g = globalThis;
    if (!g.__chaiteBootstrapPromise) {
        g.__chaiteBootstrapPromise = bootstrapOnce().catch((err) => {
            g.__chaiteBootstrapPromise = null;
            throw err;
        });
    }
    return g.__chaiteBootstrapPromise;
}
const isDirectRun = Boolean(process.argv[1] &&
    (process.argv[1].endsWith('index.ts') ||
        process.argv[1].endsWith('index.js') ||
        process.argv[1].endsWith('chaite')));
if (isDirectRun) {
    bootstrap().catch((err) => {
        console.error('[Runner] Bootstrap error:', err);
        process.exit(1);
    });
}
