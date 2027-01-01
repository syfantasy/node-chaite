import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp, Chaite, ChaiteResponse, GlobalConfig, FrontEndAuthHandler, } from './core/index.js';
import { authenticateToken } from './core/controllers/middlewares.js';
import { getConfig, saveConfig } from './config.js';
import { CHAITE_COMMANDS } from './commands.js';
import { pluginManager } from './plugin/index.js';
import { groupHistoryBuffer } from './context/groupHistoryBuffer.js';
import { handleMessage } from './index.js';
import { getStorageContext, initChaiteStorage } from './storage.js';
import { runSystemUpdate, restartProcess } from './systemUpdate.js';
const cwd = process.cwd();
// 面板目录查找顺序：
// 1. cwd 相对（本地开发 / 手动构建场景）
// 2. 包根相对（随 npm 包发布的 frontend/build，保证以任意 cwd 通过 bin 启动时都能找到）
const pkgRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PKG_VERSION = (() => {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf-8'));
        return typeof pkg?.version === 'string' && pkg.version ? pkg.version : '2.1.0';
    }
    catch {
        return '2.1.0';
    }
})();
function isLoopbackRequest(req) {
    if (req.headers?.['x-forwarded-for'])
        return false;
    const remote = String(req.socket?.remoteAddress || req.ip || '');
    return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}
function authenticateBridgeOrToken(req, res, next) {
    if (isLoopbackRequest(req)) {
        next();
        return;
    }
    authenticateToken(req, res, next);
}
function parseCookieHeader(cookieHeader) {
    const out = {};
    if (!cookieHeader)
        return out;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0)
            continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (key) {
            try {
                out[key] = decodeURIComponent(val);
            }
            catch {
                out[key] = val;
            }
        }
    }
    return out;
}
function authenticatePanelToken(req, res, next) {
    const authHeader = req.headers?.authorization;
    const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    const cookies = parseCookieHeader(req.headers?.cookie);
    const cookieToken = cookies.chaite_panel_token || '';
    const token = bearerToken || queryToken || cookieToken;
    if (!token) {
        res
            .status(401)
            .type('text/html; charset=utf-8')
            .send('<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:32px;color:#555"><h3>401 Unauthorized</h3><p>未检测到管理员凭证，请从 Chaite 控制台重新打开插件面板。</p></body>');
        return;
    }
    const authKey = Chaite.getInstance().getGlobalConfig()?.getAuthKey();
    if (!authKey || !FrontEndAuthHandler.validateJWT(authKey, token)) {
        res
            .status(401)
            .type('text/html; charset=utf-8')
            .send('<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;padding:32px;color:#555"><h3>401 Unauthorized</h3><p>管理员凭证已失效或无效，请刷新 Chaite 控制台后重试。</p></body>');
        return;
    }
    if (queryToken && queryToken === token) {
        res.setHeader('Set-Cookie', `chaite_panel_token=${encodeURIComponent(token)}; Path=/api/plugins; HttpOnly; SameSite=Lax`);
    }
    next();
}
const frontendCandidates = [
    path.resolve(cwd, 'web/build'),
    path.resolve(cwd, 'web/dist'),
    path.resolve(cwd, 'build'),
    path.resolve(pkgRoot, 'frontend/build'),
    path.resolve(pkgRoot, 'web/build'),
    path.resolve(pkgRoot, 'web/dist'),
];
const FRONTEND_DIR = frontendCandidates.find(dir => fs.existsSync(path.join(dir, 'index.html')))
    ?? path.resolve(pkgRoot, 'frontend/build');
class CustomAuthHandler extends FrontEndAuthHandler {
    constructor(staticToken) {
        super();
        this.staticToken = staticToken;
    }
    validateToken(token) {
        if (this.staticToken && token === this.staticToken) {
            return true;
        }
        return super.validateToken(token);
    }
}
export function startWebServer(config) {
    const globalConfig = new GlobalConfig();
    globalConfig.setHost(config.web.host);
    globalConfig.setPort(config.web.port);
    const initialAuthKey = (config.web.adminToken || '').trim() || crypto.randomBytes(24).toString('hex');
    globalConfig.setAuthKey(initialAuthKey);
    Chaite.getInstance().setGlobalConfig(globalConfig);
    Chaite.getInstance().setFrontendAuthHandler(new CustomAuthHandler(config.web.adminToken));
    // Link Chaite custom config to runner config
    Chaite.getInstance().setGetConfig(async () => {
        const cur = getConfig();
        return {
            basic: {
                toggleMode: cur.chat.toggleMode === 'both' ? 'at' : cur.chat.toggleMode,
                commandPrefix: cur.chat.commandPrefix || '#',
                debug: false,
                enableAt: cur.chat.enableAt !== false,
                atPresetId: cur.chat.atPresetId || '',
            },
            management: {
                whiteGroups: (cur.management.whiteGroups || []).map(String),
                blackGroups: (cur.management.blackGroups || []).map(String),
                whiteUsers: (cur.management.whiteUsers || []).map(String),
                blackUsers: (cur.management.blackUsers || []).map(String),
                masterUsers: (cur.management.masterUsers || []).map(String),
                defaultRateLimit: 0,
            },
            llm: (() => {
                const l = { ...(cur.llm || {}) };
                delete l.retainDynamicContextHistory;
                delete l.groupContextLength;
                delete l.groupContextTemplatePrefix;
                delete l.groupContextTemplateMessage;
                delete l.groupContextTemplateSuffix;
                return l;
            })(),
            groupContext: {
                enable: cur.llm?.enableGroupContext !== false,
                minMessages: cur.groupContext?.minMessages ?? 20,
                minTokens: cur.groupContext?.minTokens ?? 2000,
                maxMessages: cur.groupContext?.maxMessages ?? 100,
                maxTokens: cur.groupContext?.maxTokens ?? 10000,
                enableRichCards: cur.groupContext?.enableRichCards ?? true,
                enableForwardParse: cur.groupContext?.enableForwardParse ?? true,
                maxForwardMessages: cur.groupContext?.maxForwardMessages ?? 10,
            },
            bym: cur.bym || {},
            logging: cur.logging || { enabled: true, maxRecords: 500 },
            vision: cur.vision || { maxRecentImages: 3 },
            maintenance: {
                historyRetentionDays: cur.maintenance?.historyRetentionDays ?? 30,
                autoCleanImages: cur.maintenance?.autoCleanImages ?? true,
                maxMemoryMb: Number(cur.maintenance?.maxMemoryMb) || 0,
                memoryCheckIntervalMs: Number(cur.maintenance?.memoryCheckIntervalMs) || 60000,
            },
            chaite: {
                storage: 'sql',
                db: { dialect: 'sqlite' },
            },
        };
    });
    Chaite.getInstance().setUpdateConfigCallback(async (newCfg) => {
        const cur = getConfig();
        if (newCfg.management) {
            const parseNums = (arr) => Array.from(new Set(arr.map(Number).filter((n) => !Number.isNaN(n) && n > 0)));
            if (Array.isArray(newCfg.management.whiteGroups)) {
                cur.management.whiteGroups = parseNums(newCfg.management.whiteGroups);
            }
            if (Array.isArray(newCfg.management.blackGroups)) {
                cur.management.blackGroups = parseNums(newCfg.management.blackGroups);
            }
            if (Array.isArray(newCfg.management.whiteUsers)) {
                cur.management.whiteUsers = parseNums(newCfg.management.whiteUsers);
            }
            if (Array.isArray(newCfg.management.blackUsers)) {
                cur.management.blackUsers = parseNums(newCfg.management.blackUsers);
            }
            if (Array.isArray(newCfg.management.masterUsers)) {
                cur.management.masterUsers = parseNums(newCfg.management.masterUsers);
            }
        }
        if (newCfg.basic) {
            if (newCfg.basic.toggleMode)
                cur.chat.toggleMode = newCfg.basic.toggleMode;
            if (newCfg.basic.commandPrefix !== undefined)
                cur.chat.commandPrefix = String(newCfg.basic.commandPrefix).trim() || '#';
            if (newCfg.basic.enableAt !== undefined)
                cur.chat.enableAt = Boolean(newCfg.basic.enableAt);
            if (newCfg.basic.atPresetId !== undefined)
                cur.chat.atPresetId = newCfg.basic.atPresetId;
        }
        if (newCfg.llm) {
            const cleanedLlm = { ...newCfg.llm };
            delete cleanedLlm.retainDynamicContextHistory;
            delete cleanedLlm.groupContextLength;
            delete cleanedLlm.groupContextTemplatePrefix;
            delete cleanedLlm.groupContextTemplateMessage;
            delete cleanedLlm.groupContextTemplateSuffix;
            cur.llm = { ...cur.llm, ...cleanedLlm };
            delete cur.llm.retainDynamicContextHistory;
            delete cur.llm.groupContextLength;
            delete cur.llm.groupContextTemplatePrefix;
            delete cur.llm.groupContextTemplateMessage;
            delete cur.llm.groupContextTemplateSuffix;
        }
        if (newCfg.groupContext) {
            cur.groupContext = {
                minMessages: Number(newCfg.groupContext.minMessages) || 20,
                minTokens: Number(newCfg.groupContext.minTokens) || 2000,
                maxMessages: Number(newCfg.groupContext.maxMessages) || 100,
                maxTokens: Number(newCfg.groupContext.maxTokens) || 10000,
                enableRichCards: newCfg.groupContext.enableRichCards !== false,
                enableForwardParse: newCfg.groupContext.enableForwardParse !== false,
                maxForwardMessages: Math.min(50, Math.max(1, Math.floor(Number(newCfg.groupContext.maxForwardMessages) || 10))),
            };
            if (newCfg.groupContext.enable !== undefined) {
                if (!cur.llm)
                    cur.llm = {};
                cur.llm.enableGroupContext = Boolean(newCfg.groupContext.enable);
            }
        }
        if (newCfg.bym) {
            cur.bym = { ...cur.bym, ...newCfg.bym };
        }
        if (newCfg.logging) {
            cur.logging = { ...cur.logging, ...newCfg.logging };
        }
        if (newCfg.vision) {
            cur.vision = {
                ...cur.vision,
                ...newCfg.vision,
                compression: {
                    ...(cur.vision?.compression || {}),
                    ...(newCfg.vision?.compression || {}),
                },
            };
        }
        if (newCfg.maintenance) {
            cur.maintenance = {
                historyRetentionDays: Number(newCfg.maintenance.historyRetentionDays) || 0,
                autoCleanImages: newCfg.maintenance.autoCleanImages !== false,
                maxMemoryMb: Number(newCfg.maintenance.maxMemoryMb) || 0,
                memoryCheckIntervalMs: Number(newCfg.maintenance.memoryCheckIntervalMs) || 60000,
            };
        }
        saveConfig(cur);
        console.log('[Server] Saved updated configuration from web dashboard:', {
            whiteGroups: cur.management.whiteGroups,
            llm: cur.llm,
            bym: cur.bym,
            logging: cur.logging,
            vision: cur.vision,
            maintenance: cur.maintenance,
        });
        return newCfg;
    });
    const app = createApp((expressApp) => {
        // 插件内置 Web 面板路由：支持 Authorization Bearer、?token=<jwt>（自动种 HttpOnly Cookie）与 Cookie 鉴权，
        // 必须在通用 /api/plugins authenticateToken 之前挂载，以兼容 iframe 直接加载与面板内 fetch/静态资源请求。
        const pluginPanelRouteHandler = async (req, res) => {
            try {
                const { id } = req.params;
                const rawTail = req.params[0];
                if (req.method === 'GET' && rawTail === undefined && !req.path.endsWith('/')) {
                    const qIndex = req.originalUrl.indexOf('?');
                    const qs = qIndex >= 0 ? req.originalUrl.slice(qIndex) : '';
                    res.redirect(302, `${req.path}/${qs}`);
                    return;
                }
                const subPath = typeof rawTail === 'string' && rawTail.length > 0 ? `/${rawTail}` : '/';
                await pluginManager.handlePanelRequest(id, req, res, subPath);
            }
            catch (err) {
                console.error('[Server] Plugin panel handler error:', err);
                if (!res.headersSent) {
                    res.status(500).type('text/plain; charset=utf-8').send(err?.message || 'Plugin panel error');
                }
            }
        };
        expressApp.all('/api/plugins/:id/panel', authenticatePanelToken, pluginPanelRouteHandler);
        expressApp.all('/api/plugins/:id/panel/*', authenticatePanelToken, pluginPanelRouteHandler);
        // 安全边界：所有管理与插件扩展路由统一要求管理员 JWT 鉴权
        expressApp.use('/api/memories', authenticateToken);
        expressApp.use('/api/memory', authenticateToken);
        expressApp.use('/api/plugins', authenticateToken);
        // Memory config & fallback routes (avoids 404/HTML alert on WebUI)
        expressApp.get('/api/memories/groups', async (_req, res) => {
            try {
                const chaite = Chaite.getInstance();
                const memoryMgr = chaite.getMemoryManager();
                const provider = memoryMgr?.getActiveProvider();
                const dbGroups = typeof provider?.listGroups === 'function'
                    ? await provider.listGroups()
                    : (provider?.getStorage ? await provider.getStorage().listDistinctGroups() : []);
                const cfgGroups = (getConfig().management?.whiteGroups || []).map(String);
                const allGroups = Array.from(new Set([...dbGroups, ...cfgGroups])).filter(Boolean);
                res.json(ChaiteResponse.ok(allGroups));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err.message));
            }
        });
        expressApp.get('/api/memories', async (req, res) => {
            try {
                const chaite = Chaite.getInstance();
                const memoryMgr = chaite.getMemoryManager();
                if (!memoryMgr)
                    return res.json(ChaiteResponse.ok([]));
                const { scope, groupId, userId, key, limit, offset } = req.query;
                const filter = {};
                if (scope)
                    filter.scope = scope;
                if (groupId !== undefined && groupId !== '')
                    filter.groupId = groupId;
                if (userId !== undefined && userId !== '')
                    filter.userId = userId;
                if (key)
                    filter.key = key;
                if (limit)
                    filter.limit = Number(limit);
                if (offset)
                    filter.offset = Number(offset);
                const list = await memoryMgr.getActiveProvider().getMemories(filter);
                res.json(ChaiteResponse.ok(list));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err.message));
            }
        });
        expressApp.post('/api/memories', async (req, res) => {
            try {
                const chaite = Chaite.getInstance();
                const memoryMgr = chaite.getMemoryManager();
                if (!memoryMgr)
                    return res.status(500).json(ChaiteResponse.fail(null, 'Memory manager not available'));
                const { scope, groupId, userId, key, content, importance } = req.body || {};
                if (!scope || !key || !content) {
                    return res.status(400).json(ChaiteResponse.fail(null, 'scope, key, and content are required'));
                }
                const result = await memoryMgr.getActiveProvider().setMemory({
                    scope,
                    groupId: groupId || null,
                    userId: userId || null,
                    key: String(key).trim(),
                    content: String(content).trim(),
                    importance: importance !== undefined ? Number(importance) : 50,
                });
                res.json(ChaiteResponse.ok(result));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err.message));
            }
        });
        expressApp.put('/api/memories/:id/importance', async (req, res) => {
            try {
                const chaite = Chaite.getInstance();
                const memoryMgr = chaite.getMemoryManager();
                if (!memoryMgr)
                    return res.status(500).json(ChaiteResponse.fail(null, 'Memory manager not available'));
                const provider = memoryMgr.getActiveProvider();
                const newImp = Number(req.body?.importance);
                if (Number.isNaN(newImp)) {
                    return res.status(400).json(ChaiteResponse.fail(null, 'Invalid importance value'));
                }
                if (typeof provider?.updateImportanceById === 'function') {
                    const ok = await provider.updateImportanceById(req.params.id, newImp);
                    if (!ok)
                        return res.status(404).json(ChaiteResponse.fail(null, 'Memory not found'));
                    return res.json(ChaiteResponse.ok({ success: true }));
                }
                const storage = provider?.getStorage ? provider.getStorage() : undefined;
                if (!storage)
                    return res.status(501).json(ChaiteResponse.fail(null, 'Active memory provider does not support updating importance by ID'));
                const item = await storage.getItem(req.params.id);
                if (!item)
                    return res.status(404).json(ChaiteResponse.fail(null, 'Memory not found'));
                const ok = await storage.updateImportance(item.scope, item.targetId, item.key, newImp);
                res.json(ChaiteResponse.ok({ success: ok }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err.message));
            }
        });
        expressApp.delete('/api/memories/:id', async (req, res) => {
            try {
                const chaite = Chaite.getInstance();
                const memoryMgr = chaite.getMemoryManager();
                if (!memoryMgr)
                    return res.status(500).json(ChaiteResponse.fail(null, 'Memory manager not available'));
                const ok = await memoryMgr.getActiveProvider().deleteMemory(req.params.id);
                res.json(ChaiteResponse.ok({ removed: ok }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err.message));
            }
        });
        // 旧接口兼容降级（避免任何 404/页面报错）
        expressApp.get('/api/memory/user/memories', (_req, res) => {
            res.status(200).json(ChaiteResponse.ok([]));
        });
        expressApp.get('/api/memory/group/:groupId/facts', (_req, res) => {
            res.status(200).json(ChaiteResponse.ok([]));
        });
        expressApp.get('/api/memory/config', (_req, res) => {
            res.status(200).json(ChaiteResponse.ok({
                database: 'sqlite',
                vectorDimensions: 1536,
                extensions: {
                    simple: {
                        enabled: false,
                        libraryPath: '',
                        dictPath: '',
                    },
                },
            }));
        });
        expressApp.post('/api/memory/config', (req, res) => {
            res.status(200).json(ChaiteResponse.ok(req.body || {}));
        });
        // Memory simple-extension fallback status route (avoids 404 alert on WebUI)
        expressApp.get('/api/memory/extensions/simple/status', (_req, res) => {
            res.status(200).json(ChaiteResponse.ok({
                enabled: false,
                platform: process.platform,
                arch: process.arch,
                libraryPath: '',
                dictPath: '',
                libraryExists: false,
                dictExists: false,
            }));
        });
        expressApp.post('/api/memory/extensions/simple/download', (_req, res) => {
            res.status(200).json(ChaiteResponse.ok({}));
        });
        // Plugin Management API
        expressApp.get('/api/plugins', async (_req, res) => {
            const list = pluginManager.getPlugins();
            try {
                const storageCtx = getStorageContext();
                if (storageCtx?.presetManager) {
                    const presets = await storageCtx.presetManager.getAllPresets();
                    const presetOptions = [
                        { label: '使用系统默认预设', value: '' },
                        ...presets.map((p) => ({ label: p.name || p.id, value: p.id })),
                    ];
                    for (const item of list) {
                        if (Array.isArray(item.configSchema)) {
                            for (const field of item.configSchema) {
                                if (field.key === 'presetId' || field.source === 'presets') {
                                    field.options = presetOptions;
                                }
                            }
                        }
                    }
                }
            }
            catch (err) {
                console.warn('[Server] Failed to populate preset options for plugins:', err.message);
            }
            res.status(200).json(ChaiteResponse.ok(list));
        });
        expressApp.post('/api/plugins/:id/toggle', async (req, res) => {
            const { id } = req.params;
            const { enabled } = req.body || {};
            const ok = await pluginManager.togglePlugin(id, Boolean(enabled));
            res.status(200).json(ok ? ChaiteResponse.ok({ success: true }) : ChaiteResponse.fail(null, 'Plugin not found'));
        });
        expressApp.post('/api/plugins/:id/config', async (req, res) => {
            const { id } = req.params;
            const config = req.body?.config !== undefined ? req.body.config : req.body || {};
            const ok = await pluginManager.updatePluginConfig(id, config);
            res.status(200).json(ok ? ChaiteResponse.ok({ success: true }) : ChaiteResponse.fail(null, 'Plugin not found'));
        });
        expressApp.get('/api/plugins/:id/code', (req, res) => {
            const { id } = req.params;
            const code = pluginManager.getPluginCode(id);
            if (code === null) {
                return res.status(404).json(ChaiteResponse.fail(null, 'Single-file plugin not found'));
            }
            res.status(200).json(ChaiteResponse.ok({ code }));
        });
        expressApp.post('/api/plugins/:id/code', async (req, res) => {
            const { id } = req.params;
            const { code } = req.body || {};
            if (typeof code !== 'string') {
                return res.status(400).json(ChaiteResponse.fail(null, 'Code must be string'));
            }
            const ok = await pluginManager.savePluginCode(id, code);
            res.status(200).json(ok ? ChaiteResponse.ok({ success: true }) : ChaiteResponse.fail(null, 'Failed to save plugin'));
        });
        // 重载插件
        expressApp.post('/api/plugins/:id/reload', async (req, res) => {
            const { id } = req.params;
            const ok = await pluginManager.reloadPlugin(id);
            res.status(200).json(ok ? ChaiteResponse.ok({ success: true }) : ChaiteResponse.fail(null, 'Plugin not found'));
        });
        // 删除插件（支持是否保留配置）
        expressApp.post('/api/plugins/:id/delete', async (req, res) => {
            const { id } = req.params;
            const keepConfig = req.body?.keepConfig !== false;
            const ok = await pluginManager.deletePlugin(id, keepConfig);
            res.status(200).json(ok ? ChaiteResponse.ok({ success: true }) : ChaiteResponse.fail(null, 'Plugin not found'));
        });
        // 重置插件配置为初始默认值
        expressApp.post('/api/plugins/:id/reset-config', async (req, res) => {
            try {
                const { id } = req.params;
                const defaultConfig = await pluginManager.resetPluginConfig(id);
                res.status(200).json(ChaiteResponse.ok({ config: defaultConfig }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || 'Failed to reset plugin config'));
            }
        });
        // 触发插件自定义动作 (Action)
        expressApp.post('/api/plugins/:id/action/:action', async (req, res) => {
            try {
                const { id, action } = req.params;
                const result = await pluginManager.triggerAction(id, action, req.body);
                res.status(200).json(ChaiteResponse.ok(result));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || 'Action execution failed'));
            }
        });
        // 导出插件
        expressApp.get('/api/plugins/:id/export', async (req, res) => {
            try {
                const { id } = req.params;
                const includeConfig = req.query.includeConfig !== 'false';
                const format = req.query.format === 'raw' ? 'raw' : 'zip';
                const { filename, buffer } = await pluginManager.exportPlugin(id, includeConfig, format);
                res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
                res.setHeader('Content-Type', format === 'raw' ? 'text/javascript' : 'application/zip');
                res.send(buffer);
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '导出失败'));
            }
        });
        // 导入插件
        expressApp.post('/api/plugins/import', async (req, res) => {
            try {
                const { type, filename, base64, overwrite, customId } = req.body || {};
                if (!filename || !base64) {
                    return res.status(400).json(ChaiteResponse.fail(null, '缺少文件数据'));
                }
                const buf = Buffer.from(base64, 'base64');
                const result = await pluginManager.importPlugin(type || 'single-file', filename, buf, {
                    overwrite: Boolean(overwrite),
                    customId,
                });
                res.status(200).json(ChaiteResponse.ok(result));
            }
            catch (err) {
                if (err?.message?.startsWith('PLUGIN_CONFLICT:')) {
                    const conflictId = err.message.split(':')[1];
                    return res.status(409).json(ChaiteResponse.fail({ conflictId }, '已存在同名插件'));
                }
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '导入失败'));
            }
        });
        // Auth status check: allows frontend to know whether initial password setup is required
        expressApp.get('/api/auth/status', async (_req, res) => {
            const adminToken = (getConfig().web.adminToken || '').trim();
            res.status(200).json(ChaiteResponse.ok({
                isInitialized: Boolean(adminToken),
            }));
        });
        // Enhanced login route: supports initial password setting and verification
        expressApp.post('/api/auth/login', async (req, res) => {
            const body = req.body || {};
            const inputToken = String(body.token || '').trim();
            const curConfig = getConfig();
            const expectedToken = (curConfig.web.adminToken || '').trim();
            const authHandler = Chaite.getInstance().getFrontendAuthHandler();
            // 首次登录：未设置管理员密码时，将用户输入的密码初始化为管理员密码
            if (!expectedToken) {
                if (!inputToken) {
                    return res.status(400).json(ChaiteResponse.fail(null, '首次登录请输入您要设置的管理密码'));
                }
                curConfig.web.adminToken = inputToken;
                saveConfig(curConfig);
                globalConfig.setAuthKey(inputToken);
                Chaite.getInstance().setFrontendAuthHandler(new CustomAuthHandler(inputToken));
                console.log('[Server] 首次登录成功：已将管理密码初始化并保存至 config.json');
                const token = FrontEndAuthHandler.generateJWT(inputToken);
                return res.status(200).json(ChaiteResponse.ok({
                    token,
                    expiresIn: 30 * 24 * 60 * 60,
                    isFirstSetup: true,
                }));
            }
            const isDynamicValid = authHandler ? authHandler.validateToken(inputToken) : false;
            const isStaticValid = expectedToken && inputToken === expectedToken;
            if (isStaticValid || isDynamicValid) {
                const authKey = globalConfig.getAuthKey() || expectedToken;
                const token = FrontEndAuthHandler.generateJWT(authKey);
                res.status(200).json(ChaiteResponse.ok({
                    token,
                    expiresIn: 30 * 24 * 60 * 60,
                }));
            }
            else {
                res.status(401).json(ChaiteResponse.fail(null, '密码错误，请输入正确的管理密码'));
            }
        });
        // 增强接口：修改管理密码
        expressApp.post('/api/auth/change-password', authenticateToken, async (req, res) => {
            try {
                const { oldPassword, newPassword } = req.body || {};
                if (!newPassword || typeof newPassword !== 'string' || !newPassword.trim()) {
                    return res.status(400).json(ChaiteResponse.fail(null, '新密码不能为空'));
                }
                const curConfig = getConfig();
                const expectedToken = (curConfig.web?.adminToken || '').trim();
                // 若此前已设定密码，则校验原密码
                if (expectedToken) {
                    if (!oldPassword || oldPassword !== expectedToken) {
                        return res.status(403).json(ChaiteResponse.fail(null, '原密码错误，修改失败'));
                    }
                }
                const nextPassword = newPassword.trim();
                curConfig.web.adminToken = nextPassword;
                saveConfig(curConfig);
                globalConfig.setAuthKey(nextPassword);
                Chaite.getInstance().setFrontendAuthHandler(new CustomAuthHandler(nextPassword));
                console.log('[Server] 管理员密码修改成功并已保存至 config.json（旧会话已即时失效）');
                return res.status(200).json(ChaiteResponse.okm({ success: true }, '密码修改成功，请使用新密码重新登录'));
            }
            catch (err) {
                console.error('[Server] 修改密码失败:', err);
                return res.status(500).json(ChaiteResponse.fail(null, err?.message || '修改密码失败'));
            }
        });
        // 自动更新 Chaite（自适应独立部署版或宿主依赖版）
        // 统一走 GitHub：依赖版不再嗅探 npm registry，直接按宿主 package.json 里的
        // github:owner/repo 重新解析安装；独立版仍是 git pull（dist/frontend 随仓库分发）。
        expressApp.post('/api/system/update', authenticateToken, async (_req, res) => {
            try {
                const result = await runSystemUpdate(process.cwd());
                if (result.hasUpdate) {
                    restartProcess(process.cwd(), 1500);
                }
                return res.status(200).json(ChaiteResponse.ok({
                    mode: result.mode,
                    hasUpdate: result.hasUpdate,
                    command: result.command,
                    log: result.log,
                    message: result.message,
                }));
            }
            catch (err) {
                console.error('[System Update] 自动更新失败:', err);
                return res.status(500).json(ChaiteResponse.fail(null, `自动更新失败: ${err?.message || String(err)}`));
            }
        });
        // 手动重启 Chaite
        expressApp.post('/api/system/restart', authenticateToken, async (_req, res) => {
            try {
                restartProcess(process.cwd(), 1000);
                return res.status(200).json(ChaiteResponse.okm({ restarting: true }, '服务正在重启，请稍候...'));
            }
            catch (err) {
                console.error('[System Restart] 重启失败:', err);
                return res.status(500).json(ChaiteResponse.fail(null, `重启失败: ${err?.message || String(err)}`));
            }
        });
        // ==================== Bridge API (供外部 Bot / chatgpt-plugin 对接) ====================
        // 仅允许本机回环（127.0.0.1 / ::1）直连或携带有效管理员 JWT 调用，禁止局域网/公网免密访问
        // 1. 旁路群聊消息流水录入
        expressApp.post('/api/bridge/record', authenticateBridgeOrToken, async (req, res) => {
            try {
                const event = req.body?.event;
                if (event && event.message_type === 'group' && event.group_id) {
                    await groupHistoryBuffer.recordMessage(event);
                }
                res.status(200).json(ChaiteResponse.ok({ recorded: true }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '记录失败'));
            }
        });
        // 2. 对话处理网关
        expressApp.post('/api/bridge/chat', authenticateBridgeOrToken, async (req, res) => {
            try {
                const { text, event, presetId } = req.body || {};
                if (!event) {
                    return res.status(400).json(ChaiteResponse.fail(null, '缺少 event 参数'));
                }
                const replies = [];
                const virtualAdapter = {
                    // 宿主可通过 event.self_id 注入真实机器人 QQ 号（如 chatgpt-plugin bridge 模式）
                    getSelfId: () => event.self_id || 0,
                    sendGroupMsg: async (_gid, msg) => {
                        replies.push(msg);
                    },
                    sendPrivateMsg: async (_uid, msg) => {
                        replies.push(msg);
                    },
                };
                const chaiteEvent = {
                    type: event.message_type === 'group' ? 'group_message' : 'private_message',
                    userId: String(event.user_id),
                    groupId: event.group_id ? String(event.group_id) : undefined,
                    messageId: event.message_id,
                    text: text || event.raw_message || '',
                    raw: { ...event, _adapter: virtualAdapter },
                    client: virtualAdapter,
                    sender: event.sender,
                    // handleMessage 及其错误分支通过 event.reply 发送回复，必须收集到 replies
                    reply: async (msg) => {
                        replies.push(msg);
                    },
                };
                if (presetId) {
                    chaiteEvent.presetId = presetId;
                }
                const storageCtx = getStorageContext() || await initChaiteStorage();
                await handleMessage(chaiteEvent, storageCtx);
                // 整理回复结果
                let replyText = '';
                const images = [];
                const appendSegment = (seg) => {
                    if (seg?.type === 'text' && seg.data?.text)
                        replyText += (replyText ? '\n' : '') + seg.data.text;
                    if (seg?.type === 'image' && seg.data?.file)
                        images.push(seg.data.file);
                };
                for (const rep of replies) {
                    if (typeof rep === 'string') {
                        replyText += (replyText ? '\n' : '') + rep;
                    }
                    else if (Array.isArray(rep)) {
                        for (const seg of rep)
                            appendSegment(seg);
                    }
                    else if (rep && typeof rep === 'object') {
                        // Runner 主流程的回复约定是 event.reply({ text, reply })，必须处理对象形态
                        if (typeof rep.text === 'string' && rep.text) {
                            replyText += (replyText ? '\n' : '') + rep.text;
                        }
                        else if (rep.type) {
                            appendSegment(rep);
                        }
                    }
                }
                res.status(200).json(ChaiteResponse.ok({
                    text: replyText,
                    images,
                    rawReplies: replies,
                }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '处理异常'));
            }
        });
        // 3. 重置对话上下文
        expressApp.post('/api/bridge/reset', authenticateBridgeOrToken, async (req, res) => {
            try {
                const { groupId } = req.body || {};
                if (groupId) {
                    groupHistoryBuffer.clear(groupId);
                }
                res.status(200).json(ChaiteResponse.ok({ reset: true }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '重置失败'));
            }
        });
        // 4. 获取免密进入 Web 管理面板的 Token（严格限制本机回环或已认证请求）
        expressApp.get('/api/bridge/panel-token', authenticateBridgeOrToken, async (_req, res) => {
            try {
                const authKey = globalConfig.getAuthKey();
                if (!authKey) {
                    return res.status(500).json(ChaiteResponse.fail(null, 'Auth key not initialized'));
                }
                const token = FrontEndAuthHandler.generateJWT(authKey);
                res.status(200).json(ChaiteResponse.ok({ token }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '获取失败'));
            }
        });
        // 5. 健康检查
        expressApp.get('/api/bridge/status', async (_req, res) => {
            res.status(200).json(ChaiteResponse.ok({ status: 'online', version: PKG_VERSION }));
        });
        // 6. 预设触发词列表（供宿主适配器在 @/命令前缀之外实现"喊触发词"唤醒；
        //    仅限本机回环或已认证请求）
        expressApp.get('/api/bridge/preset-triggers', authenticateBridgeOrToken, async (_req, res) => {
            try {
                const storageCtx = globalThis.chaiteStorageCtx || getStorageContext();
                const presets = storageCtx?.presetManager ? await storageCtx.presetManager.listInstances() : [];
                const items = (presets || [])
                    .map((p) => ({
                    presetId: p.id,
                    prefixes: Array.isArray(p.prefixes) && p.prefixes.length > 0
                        ? p.prefixes.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
                        : (typeof p.prefix === 'string' && p.prefix.trim() ? [p.prefix.trim()] : []),
                    prefixAnywhere: p.prefixAnywhere !== false,
                }))
                    .filter((x) => x.prefixes.length > 0);
                res.status(200).json(ChaiteResponse.ok({ items }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '获取失败'));
            }
        });
        // 指令注册表（单一来源见 src/commands.ts）：宿主适配器据此把命中
        // 指令的消息原样转发到 /api/bridge/chat，由 handleMessage 执行。
        expressApp.get('/api/bridge/commands', authenticateBridgeOrToken, async (_req, res) => {
            try {
                const cfg = getConfig();
                res.status(200).json(ChaiteResponse.ok({
                    prefix: (cfg.chat?.commandPrefix || '#').trim(),
                    commands: CHAITE_COMMANDS,
                }));
            }
            catch (err) {
                res.status(500).json(ChaiteResponse.fail(null, err?.message || '获取失败'));
            }
        });
    }, { frontendDir: FRONTEND_DIR });
    const server = app.listen(config.web.port, config.web.host, () => {
        console.log(`[Server] Chaite Web 控制台已启动: http://${config.web.host}:${config.web.port}`);
        if (!config.web.adminToken) {
            console.log('[Server] 提示: 当前尚未设置管理密码，首次访问控制台时直接输入即可完成初始设置。');
        }
    });
    // 自更新重启时，旧进程退出与新进程监听存在时间差，新进程很容易撞上 EADDRINUSE，
    // 结果就是「更新完面板打不开」。这里在重启窗口内自动重试绑定端口，最多 30 次 / 30 秒。
    let listenRetries = 0;
    server.on('error', (err) => {
        if (err?.code === 'EADDRINUSE' && listenRetries < 30) {
            listenRetries += 1;
            console.warn(`[Server] 端口 ${config.web.port} 仍被上一个进程占用，1 秒后重试 (${listenRetries}/30)...`);
            setTimeout(() => {
                try {
                    server.listen(config.web.port, config.web.host);
                }
                catch {
                    // 下一轮 error 事件继续处理
                }
            }, 1000);
            return;
        }
        console.error('[Server] Chaite Web 控制台监听失败:', err);
    });
    return { app, server };
}
