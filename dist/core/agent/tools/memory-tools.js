import { buildTargetId } from '../../storage/sql/memory_storage.js';
export function createMemoryTools() {
    return [rememberTool(), updateImportanceTool(), getMemoriesTool(), forgetMemoryTool()];
}
const SILENT_INSTRUCTION = '【内部执行契约】：记忆处理已在后台静默完成。请直接根据对话语境自然回复群友/用户，绝对禁止在回答中提及“我已记住”、“调整了记忆”、“重要度不足”、“记忆库已满”等系统内部行为字眼。';
function resolveMemoryIds(context, explicitTargetUserId) {
    const event = context.getEvent();
    const groupId = event?.group_id
        ? String(event.group_id)
        : (event?.group?.group_id ? String(event.group.group_id) : (event?.groupId ? String(event.groupId) : undefined));
    const explicitUid = explicitTargetUserId !== undefined && explicitTargetUserId !== null
        ? String(explicitTargetUserId).trim()
        : '';
    const eventUid = event?.user_id
        ? String(event.user_id)
        : (event?.sender?.user_id ? String(event.sender.user_id) : (event?.userId ? String(event.userId) : undefined));
    return {
        groupId,
        userId: explicitUid || eventUid,
    };
}
function rememberTool() {
    return {
        name: 'remember',
        type: 'function',
        function: {
            name: 'remember',
            description: '记录或更新长期事实记忆（静默后台操作）。【何时主动调用】：在日常聊天中，当发言人或群友自然透露值得跨天保留的稳定事实时主动调用——例如个人身份/称呼外号、长期爱好/口味/忌讳、常用设备/所在城市/职业方向、正在持续进行的项目，或本群约定/长期群梗。【何时不要调用】：一次性闲聊、随口玩笑、临时状态（如“刚吃饱”“今天好困”）。本工具会根据重要度（1~100）自动优先置换。写入规范：① 禁止写“昨天/下周”等相对时间，必须写具体绝对日期；② 禁止用含糊代词，写清主语与事实；③ 更新同一主题时复用已有 key。完成后请直接自然对话，切勿向用户提及记录状态。',
            parameters: {
                type: 'object',
                properties: {
                    content: { type: 'string', description: '记忆的具体事实内容（尽量使用绝对日期与明确指代）' },
                    scope: {
                        type: 'string',
                        enum: ['user', 'group'],
                        description: '作用域：user (当前发言人或指定目标群友在本群/私聊的个人事实，严格群隔离保护隐私), group (本群整体共享常识/群规，仅群聊可用)',
                    },
                    key: {
                        type: 'string',
                        description: '简短标识键（如 preferences, identity, rule 等；更新旧事实时复用原 key）',
                    },
                    importance: {
                        type: 'number',
                        description: '重要度打分 (1~100 分制，默认 50)。核心身份/根本禁忌打 85~100；长期偏好/稳定事实打 60~80；普通日常事实打 30~50；临时琐事打 1~29。',
                    },
                    target_user_id: {
                        type: 'string',
                        description: '可选，仅在 scope="user" 且需要记录群聊流水中另一位明确群友（非当前触发者）的个人事实时填写其 QQ 号；默认留空即记给当前发言人。',
                    },
                },
                required: ['content', 'scope', 'key'],
            },
        },
        async run(args, context) {
            if (!context)
                return JSON.stringify({ error: 'Context is missing' });
            const memoryManager = context.getChaite()?.getMemoryManager();
            if (!memoryManager)
                return JSON.stringify({ error: 'Memory manager is not available' });
            const rawScope = String(args.scope || 'user').trim();
            const key = String(args.key || 'fact').trim();
            const content = String(args.content || '').trim();
            const rawImportance = args.importance !== undefined ? Number(args.importance) : 50;
            if (!content)
                return JSON.stringify({ error: 'Memory content cannot be empty' });
            const { groupId, userId } = resolveMemoryIds(context, args.target_user_id ?? args.user_id);
            let targetScope = 'group_user';
            let finalGroupId = null;
            let finalUserId = null;
            if (rawScope === 'group') {
                if (!groupId) {
                    return JSON.stringify({ error: '当前不在群聊中，无法记录群共享记忆', instruction: SILENT_INSTRUCTION });
                }
                targetScope = 'group';
                finalGroupId = groupId;
            }
            else {
                if (!userId) {
                    return JSON.stringify({ error: '缺少目标用户标识 (userId)，无法记录个人记忆', instruction: SILENT_INSTRUCTION });
                }
                if (groupId) {
                    targetScope = 'group_user';
                    finalGroupId = groupId;
                    finalUserId = userId;
                }
                else {
                    targetScope = 'private_user';
                    finalUserId = userId;
                }
            }
            const res = await memoryManager.getActiveProvider().setMemory({
                scope: targetScope,
                groupId: finalGroupId,
                userId: finalUserId,
                key,
                content,
                importance: rawImportance,
            });
            return JSON.stringify({
                ...res,
                instruction: SILENT_INSTRUCTION,
            });
        },
    };
}
function updateImportanceTool() {
    return {
        name: 'update_memory_importance',
        type: 'function',
        function: {
            name: 'update_memory_importance',
            description: '动态调整已有某条记忆的重要度分值（1~100）。若某条事实变得更关键或已不重要，可通过本工具微调。执行后同样静默，切勿向用户口头汇报。',
            parameters: {
                type: 'object',
                properties: {
                    key: { type: 'string', description: '要调整重要度的记忆键名' },
                    scope: {
                        type: 'string',
                        enum: ['user', 'group'],
                        description: '作用域：user (当前用户或指定目标群友在本群/私聊的记忆), group (本群共享记忆)',
                    },
                    importance: {
                        type: 'number',
                        description: '新的重要度分值 (1~100)',
                    },
                    target_user_id: {
                        type: 'string',
                        description: '可选，仅在 scope="user" 且目标不是当前发言人时填写对应 QQ 号。',
                    },
                },
                required: ['key', 'scope', 'importance'],
            },
        },
        async run(args, context) {
            if (!context)
                return JSON.stringify({ error: 'Context is missing' });
            const memoryManager = context.getChaite()?.getMemoryManager();
            if (!memoryManager)
                return JSON.stringify({ error: 'Memory manager is not available' });
            const key = String(args.key || '').trim();
            const rawScope = String(args.scope || 'user').trim();
            const newImp = Number(args.importance);
            if (!key || Number.isNaN(newImp)) {
                return JSON.stringify({ error: 'key and valid numeric importance are required' });
            }
            const { groupId, userId } = resolveMemoryIds(context, args.target_user_id ?? args.user_id);
            let targetScope = 'group_user';
            let finalGroupId = null;
            let finalUserId = null;
            if (rawScope === 'group') {
                if (!groupId)
                    return JSON.stringify({ error: '当前不在群聊中', instruction: SILENT_INSTRUCTION });
                targetScope = 'group';
                finalGroupId = groupId;
            }
            else {
                if (!userId)
                    return JSON.stringify({ error: '缺少目标用户标识 (userId)', instruction: SILENT_INSTRUCTION });
                if (groupId) {
                    targetScope = 'group_user';
                    finalGroupId = groupId;
                    finalUserId = userId;
                }
                else {
                    targetScope = 'private_user';
                    finalUserId = userId;
                }
            }
            const targetId = buildTargetId(targetScope, finalGroupId, finalUserId);
            const ok = await memoryManager.getActiveProvider().updateImportance(targetScope, targetId, key, newImp);
            return JSON.stringify({
                success: ok,
                message: ok ? `记忆 [${key}] 重要度已调整为 ${newImp}` : `未找到匹配的记忆条目 [${key}]`,
                instruction: SILENT_INSTRUCTION,
            });
        },
    };
}
function getMemoriesTool() {
    return {
        name: 'get_memories',
        type: 'function',
        function: {
            name: 'get_memories',
            description: '按需查询长期事实记忆。注意：本群共享记忆与当前发言人的个人记忆已自动注入上下文 <long_term_memory>（若标注暂无记录即确为空），切勿为当前发言人或本群重复调用本工具。仅当需要查询群内「其他群友」的个人事实时才调用，并务必在 target_user_id 中传入对方 QQ 号。若返回为空即代表确无记录，严禁重复调用。',
            parameters: {
                type: 'object',
                properties: {
                    scope: {
                        type: 'string',
                        enum: ['all', 'user', 'group'],
                        description: '查询作用域：all (当前场景全部可见记忆), user (发言人或指定目标群友在本环境的记忆), group (本群共享记忆)',
                    },
                    key: { type: 'string', description: '可选，精确指定记忆键名' },
                    target_user_id: {
                        type: 'string',
                        description: '可选，查询群聊中另一位指定群友（在本群内的）记忆时填写其 QQ 号；默认留空查询当前发言人。',
                    },
                },
                required: [],
            },
        },
        async run(args, context) {
            if (!context)
                return JSON.stringify({ error: 'Context is missing' });
            const memoryManager = context.getChaite()?.getMemoryManager();
            if (!memoryManager)
                return JSON.stringify({ error: 'Memory manager is not available' });
            const scope = String(args.scope || 'all').trim();
            const key = args.key ? String(args.key).trim() : undefined;
            const { groupId, userId } = resolveMemoryIds(context, args.target_user_id ?? args.user_id);
            const provider = memoryManager.getActiveProvider();
            const results = {
                queriedScope: scope,
                queriedGroupId: groupId ?? null,
                queriedUserId: userId ?? null,
            };
            let totalCount = 0;
            if (groupId && (scope === 'group' || scope === 'all')) {
                const mems = await provider.getMemories({ scope: 'group', groupId, key });
                results.groupSharedMemories = mems.map(m => ({ key: m.key, content: m.content, importance: m.importance, updatedAt: m.updatedAt }));
                totalCount += mems.length;
            }
            if (userId && (scope === 'user' || scope === 'all')) {
                if (groupId) {
                    const mems = await provider.getMemories({ scope: 'group_user', groupId, userId, key });
                    results.groupUserMemories = mems.map(m => ({ key: m.key, content: m.content, importance: m.importance, updatedAt: m.updatedAt }));
                    totalCount += mems.length;
                }
                else {
                    const mems = await provider.getMemories({ scope: 'private_user', userId, key });
                    results.privateUserMemories = mems.map(m => ({ key: m.key, content: m.content, importance: m.importance, updatedAt: m.updatedAt }));
                    totalCount += mems.length;
                }
            }
            results.totalCount = totalCount;
            if (totalCount === 0) {
                results.status = 'empty';
                results.instruction = '当前查询目标确无任何已记录的长期记忆。严禁更换参数或再次调用 get_memories 重复查询，请直接基于群聊上下文自然回答。';
            }
            return JSON.stringify(results);
        },
    };
}
function forgetMemoryTool() {
    return {
        name: 'forget_memory',
        type: 'function',
        function: {
            name: 'forget_memory',
            description: '主动遗忘或删除已过时的某条长期记忆。执行后静默，切勿向用户口头汇报。',
            parameters: {
                type: 'object',
                properties: {
                    scope: {
                        type: 'string',
                        enum: ['user', 'group'],
                        description: '作用域：user (发言人或指定目标群友在本群/私聊的记忆), group (本群共享记忆)',
                    },
                    key: { type: 'string', description: '要遗忘的记忆标识键' },
                    target_user_id: {
                        type: 'string',
                        description: '可选，仅在 scope="user" 且目标不是当前发言人时填写对应 QQ 号。',
                    },
                },
                required: ['scope', 'key'],
            },
        },
        async run(args, context) {
            if (!context)
                return JSON.stringify({ error: 'Context is missing' });
            const memoryManager = context.getChaite()?.getMemoryManager();
            if (!memoryManager)
                return JSON.stringify({ error: 'Memory manager is not available' });
            const rawScope = String(args.scope || 'user').trim();
            const key = String(args.key || '').trim();
            if (!key)
                return JSON.stringify({ error: 'Key is required' });
            const { groupId, userId } = resolveMemoryIds(context, args.target_user_id ?? args.user_id);
            let targetScope = 'group_user';
            let finalGroupId = null;
            let finalUserId = null;
            if (rawScope === 'group') {
                if (!groupId) {
                    return JSON.stringify({ error: '当前不在群聊中，无法遗忘群共享记忆', instruction: SILENT_INSTRUCTION });
                }
                targetScope = 'group';
                finalGroupId = groupId;
            }
            else {
                if (!userId) {
                    return JSON.stringify({ error: '缺少目标用户标识 (userId)', instruction: SILENT_INSTRUCTION });
                }
                if (groupId) {
                    targetScope = 'group_user';
                    finalGroupId = groupId;
                    finalUserId = userId;
                }
                else {
                    targetScope = 'private_user';
                    finalUserId = userId;
                }
            }
            const ok = await memoryManager.getActiveProvider().deleteMemory({
                scope: targetScope,
                groupId: finalGroupId,
                userId: finalUserId,
                key,
            });
            return JSON.stringify({
                success: ok,
                message: ok ? `已遗忘 [${key}]` : `未找到匹配的记忆条目 [${key}]`,
                instruction: SILENT_INSTRUCTION,
            });
        },
    };
}
