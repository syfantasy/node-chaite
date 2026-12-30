import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import schedule from '@karinjs/node-schedule';
import JSZip from 'jszip';
import { COMMON_PLUGIN_SCHEMA_FIELDS, } from './types.js';
import { PluginKVStorage } from './storage.js';
import { Chaite } from '../core/core/chaite.js';
import { InMemorySkillImpl } from '../core/agent/skills/SkillRegistry.js';
import { groupHistoryBuffer } from '../context/groupHistoryBuffer.js';
export class PluginManager {
    constructor(pluginsDir, driver) {
        this.pluginsDir = pluginsDir;
        this.plugins = new Map();
        this.adapters = new Map();
        this.services = new Map();
        this.protocolHooks = [];
        this.rosterHooks = [];
        this.flowHooks = [];
        this.scriptsDir = path.join(pluginsDir, 'scripts');
        this.appsDir = path.join(pluginsDir, 'apps');
        this.cacheDir = path.join(pluginsDir, '.cache', 'runtime');
        if (!fs.existsSync(this.scriptsDir)) {
            fs.mkdirSync(this.scriptsDir, { recursive: true });
        }
        if (!fs.existsSync(this.appsDir)) {
            fs.mkdirSync(this.appsDir, { recursive: true });
        }
        if (!fs.existsSync(this.cacheDir)) {
            fs.mkdirSync(this.cacheDir, { recursive: true });
        }
        this.stateFilePath = path.join(pluginsDir, '.plugins_state.json');
        if (driver) {
            this.kvStorage = new PluginKVStorage(driver);
        }
    }
    setDriver(driver) {
        this.kvStorage = new PluginKVStorage(driver);
    }
    getAdapter(name = 'onebot') {
        return this.adapters.get(name) || globalThis.onebotClient;
    }
    registerService(name, service) {
        this.services.set(name, service);
        if (name === 'renderer') {
            ;
            globalThis.chaiteRenderer = service;
        }
    }
    getService(name) {
        return this.services.get(name);
    }
    loadState() {
        try {
            if (fs.existsSync(this.stateFilePath)) {
                return JSON.parse(fs.readFileSync(this.stateFilePath, 'utf-8'));
            }
        }
        catch (e) {
            console.warn('[PluginManager] Failed to read state file:', e);
        }
        return {};
    }
    saveState(state) {
        try {
            fs.writeFileSync(this.stateFilePath, JSON.stringify(state, null, 2), 'utf-8');
        }
        catch (e) {
            console.warn('[PluginManager] Failed to save state file:', e);
        }
    }
    async loadAll() {
        console.log('[PluginManager] Scanning plugins in:', this.pluginsDir);
        this.plugins.clear();
        const state = this.loadState();
        // 1. 扫描工程包插件 (plugins/apps/<id>/)
        if (fs.existsSync(this.appsDir)) {
            const appEntries = fs.readdirSync(this.appsDir, { withFileTypes: true });
            for (const entry of appEntries) {
                if (entry.name.startsWith('.'))
                    continue;
                const fullPath = path.join(this.appsDir, entry.name);
                if (entry.isDirectory()) {
                    const pluginId = entry.name;
                    await this.loadDirectoryPlugin(pluginId, fullPath, state[pluginId]?.enabled ?? true);
                }
            }
        }
        // 2. 扫描单 JS 脚本插件 (plugins/scripts/<id>/ 或 plugins/scripts/<id>.js)
        if (fs.existsSync(this.scriptsDir)) {
            const scriptEntries = fs.readdirSync(this.scriptsDir, { withFileTypes: true });
            for (const entry of scriptEntries) {
                if (entry.name.startsWith('.'))
                    continue;
                const fullPath = path.join(this.scriptsDir, entry.name);
                if (entry.isDirectory()) {
                    const pluginId = entry.name;
                    await this.loadScriptPluginDir(pluginId, fullPath, state[pluginId]?.enabled ?? true);
                }
                else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
                    // 自动建目录归拢
                    const pluginId = path.parse(entry.name).name;
                    const targetDir = path.join(this.scriptsDir, pluginId);
                    if (!fs.existsSync(targetDir)) {
                        fs.mkdirSync(targetDir, { recursive: true });
                        fs.renameSync(fullPath, path.join(targetDir, 'index.js'));
                    }
                    await this.loadScriptPluginDir(pluginId, targetDir, state[pluginId]?.enabled ?? true);
                }
            }
        }
        // 3. 根目录兼任（若直接放于 plugins/ 下）
        const rootIgnored = new Set(['.cache', '.git', 'node_modules', '.plugins_state.json', 'apps', 'scripts']);
        if (fs.existsSync(this.pluginsDir)) {
            const entries = fs.readdirSync(this.pluginsDir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name.startsWith('.') || rootIgnored.has(entry.name))
                    continue;
                const fullPath = path.join(this.pluginsDir, entry.name);
                if (entry.isDirectory()) {
                    const pluginId = entry.name;
                    if (this.plugins.has(pluginId))
                        continue;
                    const hasPackageJson = fs.existsSync(path.join(fullPath, 'package.json'));
                    const isEnabled = state[pluginId]?.enabled ?? true;
                    if (hasPackageJson) {
                        await this.loadDirectoryPlugin(pluginId, fullPath, isEnabled);
                    }
                    else {
                        await this.loadScriptPluginDir(pluginId, fullPath, isEnabled);
                    }
                }
            }
        }
        console.log(`[PluginManager] Loaded ${this.plugins.size} plugin(s).`);
    }
    async loadScriptPluginDir(id, dirPath, enabled) {
        try {
            let entryFile = 'index.js';
            if (!fs.existsSync(path.join(dirPath, entryFile))) {
                // 查找同名或唯一 js
                const files = fs.readdirSync(dirPath).filter(f => f.endsWith('.js') || f.endsWith('.mjs'));
                if (files.length > 0) {
                    entryFile = files[0];
                }
                else {
                    console.warn(`[PluginManager] Script plugin "${id}" missing JS file in: ${dirPath}`);
                    return null;
                }
            }
            const entryPath = path.join(dirPath, entryFile);
            const configPath = path.join(dirPath, 'config.json');
            let config = {};
            if (fs.existsSync(configPath)) {
                try {
                    config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                }
                catch { }
            }
            const schemaPath = path.join(dirPath, 'schema.json');
            let configSchema = undefined;
            if (fs.existsSync(schemaPath)) {
                try {
                    configSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
                }
                catch { }
            }
            const instance = {
                meta: {
                    id,
                    name: id,
                    type: 'single-file',
                    enabled,
                    entryPath,
                    configSchema,
                    config,
                },
                commands: [],
                pokeHandlers: [],
                memberJoinHandlers: [],
                memberLeaveHandlers: [],
                requestHandlers: [],
                recallHandlers: [],
                actions: new Map(),
                middlewares: [],
                cronJobs: [],
                cleanupFns: [],
                adapters: new Map(),
                modelProviders: new Map(),
                tools: [],
                skills: [],
                services: new Map(),
            };
            if (enabled) {
                await this.initPluginModule(instance, entryPath, config);
            }
            this.plugins.set(id, instance);
            return instance;
        }
        catch (err) {
            console.error(`[PluginManager] Failed to load script plugin "${id}":`, err);
            return null;
        }
    }
    async loadDirectoryPlugin(id, dirPath, enabled) {
        try {
            const pkgPath = path.join(dirPath, 'package.json');
            const schemaPath = path.join(dirPath, 'schema.json');
            const configPath = path.join(dirPath, 'config.json');
            let pkg = {};
            if (fs.existsSync(pkgPath)) {
                try {
                    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
                }
                catch { }
            }
            let configSchema = undefined;
            if (fs.existsSync(schemaPath)) {
                try {
                    configSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
                }
                catch { }
            }
            let config = {};
            if (fs.existsSync(configPath)) {
                try {
                    config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                }
                catch { }
            }
            const entryFile = pkg.main || 'index.js';
            const entryPath = path.join(dirPath, entryFile);
            if (!fs.existsSync(entryPath)) {
                console.warn(`[PluginManager] Directory plugin "${id}" missing entry file: ${entryFile}`);
                return null;
            }
            const instance = {
                meta: {
                    id,
                    name: pkg.name || id,
                    version: pkg.version || '1.0.0',
                    description: pkg.description || '',
                    author: pkg.author || '',
                    type: 'directory',
                    enabled,
                    entryPath,
                    configSchema,
                    config,
                },
                commands: [],
                pokeHandlers: [],
                memberJoinHandlers: [],
                memberLeaveHandlers: [],
                requestHandlers: [],
                recallHandlers: [],
                actions: new Map(),
                middlewares: [],
                cronJobs: [],
                cleanupFns: [],
                adapters: new Map(),
                modelProviders: new Map(),
                tools: [],
                skills: [],
                services: new Map(),
            };
            if (enabled) {
                await this.initPluginModule(instance, entryPath, config);
            }
            this.plugins.set(id, instance);
            return instance;
        }
        catch (err) {
            console.error(`[PluginManager] Failed to load directory plugin "${id}":`, err);
            return null;
        }
    }
    async clearInstanceResources(instance) {
        for (const cancel of instance.cronJobs) {
            try {
                cancel();
            }
            catch { }
        }
        instance.cronJobs = [];
        for (const cleanup of instance.cleanupFns) {
            try {
                await cleanup();
            }
            catch (err) {
                console.error(`[PluginManager] Cleanup error in "${instance.meta.name}":`, err);
            }
        }
        instance.cleanupFns = [];
        if (instance.skills && instance.skills.length > 0) {
            try {
                const chaite = Chaite.getInstance();
                const registry = chaite?.getSkillRegistry?.();
                if (registry) {
                    for (const skillId of instance.skills) {
                        registry.unregisterDynamicSkill(skillId);
                    }
                }
            }
            catch { }
            instance.skills = [];
        }
        instance.commands = [];
        instance.pokeHandlers = [];
        instance.memberJoinHandlers = [];
        instance.memberLeaveHandlers = [];
        instance.requestHandlers = [];
        instance.recallHandlers = [];
        instance.actions.clear();
        instance.panel = undefined;
        instance.middlewares = [];
        for (const key of instance.adapters.keys()) {
            this.adapters.delete(key);
        }
        instance.adapters.clear();
        for (const key of instance.services.keys()) {
            this.services.delete(key);
        }
        instance.services.clear();
        if (!this.services.has('renderer')) {
            delete globalThis.chaiteRenderer;
        }
        instance.modelProviders.clear();
        instance.tools = [];
    }
    /**
     * 影子拷贝会把插件移到 <宿主>/plugins/.cache/runtime/<id>/<ts>/ 下运行，
     * 相对导入的解析根整体下移一层，需要两层符号链接补偿：
     *  1. runtime 根 ↔ 宿主根（pluginsDir/..）：插件里 `../../../x` 原解析到
     *     <宿主根>/x（如 Yunzai 插件的 ../../../lib/plugins/plugin.js）；
     *  2. runtime/<id> ↔ plugins 目录：插件里 `../../x` 原解析到兄弟插件
     *     plugins/x（如 ../other 与 ../../other/restart.js）。
     * 已存在的条目一律跳过。
     */
    ensureRuntimePathShim(id) {
        try {
            const hostRoot = path.resolve(this.pluginsDir, '..');
            for (const entry of fs.readdirSync(hostRoot, { withFileTypes: true })) {
                if (entry.name === 'plugins' || entry.name === '.cache')
                    continue;
                const dest = path.join(this.cacheDir, entry.name);
                if (fs.existsSync(dest))
                    continue;
                try {
                    fs.symlinkSync(path.join(hostRoot, entry.name), dest, 'junction');
                }
                catch { }
            }
            const pluginCacheRoot = path.join(this.cacheDir, id);
            fs.mkdirSync(pluginCacheRoot, { recursive: true });
            for (const entry of fs.readdirSync(this.pluginsDir, { withFileTypes: true })) {
                if (entry.name === id || entry.name === '.cache')
                    continue;
                const dest = path.join(pluginCacheRoot, entry.name);
                if (fs.existsSync(dest))
                    continue;
                try {
                    fs.symlinkSync(path.join(this.pluginsDir, entry.name), dest, 'junction');
                }
                catch { }
            }
        }
        catch { }
    }
    prepareDirectoryRuntime(id, dirPath, relativeEntry) {
        this.ensureRuntimePathShim(id);
        const pluginCacheRoot = path.join(this.cacheDir, id);
        if (!fs.existsSync(pluginCacheRoot)) {
            fs.mkdirSync(pluginCacheRoot, { recursive: true });
        }
        const version = String(Date.now());
        const shadowDir = path.join(pluginCacheRoot, version);
        fs.mkdirSync(shadowDir, { recursive: true });
        const copyRecursive = (src, dest) => {
            const entries = fs.readdirSync(src, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.cache')
                    continue;
                const srcPath = path.join(src, entry.name);
                const destPath = path.join(dest, entry.name);
                if (entry.isDirectory()) {
                    fs.mkdirSync(destPath, { recursive: true });
                    copyRecursive(srcPath, destPath);
                }
                else if (entry.isFile()) {
                    fs.copyFileSync(srcPath, destPath);
                }
            }
        };
        copyRecursive(dirPath, shadowDir);
        // 若原目录存在私有 node_modules，建立符号链接使依赖解析无损保留
        const originNodeModules = path.join(dirPath, 'node_modules');
        const shadowNodeModules = path.join(shadowDir, 'node_modules');
        if (fs.existsSync(originNodeModules) && !fs.existsSync(shadowNodeModules)) {
            try {
                fs.symlinkSync(originNodeModules, shadowNodeModules, 'junction');
            }
            catch { }
        }
        // 自动规范化 package.json：若缺失 type 则自动补齐 "type": "module"，消除 ESM 警告与二次重析
        const shadowPkgPath = path.join(shadowDir, 'package.json');
        if (fs.existsSync(shadowPkgPath)) {
            try {
                const pkgData = JSON.parse(fs.readFileSync(shadowPkgPath, 'utf-8'));
                if (!pkgData.type) {
                    pkgData.type = 'module';
                    fs.writeFileSync(shadowPkgPath, JSON.stringify(pkgData, null, 2), 'utf-8');
                }
            }
            catch { }
        }
        // 清理该插件旧版本的影子目录（路径 shim 建的符号链接保留）
        try {
            const existing = fs.readdirSync(pluginCacheRoot);
            for (const oldVer of existing) {
                if (oldVer === version)
                    continue;
                const oldPath = path.join(pluginCacheRoot, oldVer);
                try {
                    if (fs.lstatSync(oldPath).isSymbolicLink())
                        continue;
                }
                catch { }
                fs.rmSync(oldPath, { recursive: true, force: true });
            }
        }
        catch { }
        return path.join(shadowDir, relativeEntry);
    }
    async initPluginModule(instance, entryPath, config) {
        await this.clearInstanceResources(instance);
        let runEntryPath = entryPath;
        if (instance.meta.type === 'directory') {
            const pluginDir = path.dirname(entryPath);
            const relativeEntry = path.relative(pluginDir, entryPath);
            runEntryPath = this.prepareDirectoryRuntime(instance.meta.id, pluginDir, relativeEntry);
        }
        const fileUrl = `${pathToFileURL(runEntryPath).href}?t=${Date.now()}`;
        const mod = await import(fileUrl);
        instance.rawModule = mod;
        const meta = instance.meta;
        if (mod.name)
            meta.name = mod.name;
        if (mod.version)
            meta.version = mod.version;
        if (mod.description)
            meta.description = mod.description;
        if (mod.author)
            meta.author = mod.author;
        if (mod.configSchema && !meta.configSchema)
            meta.configSchema = mod.configSchema;
        const storageClient = this.kvStorage?.createScopedClient(meta.id) || {
            get: async () => undefined,
            set: async () => { },
            delete: async () => false,
            list: async () => ({}),
            clear: async () => 0,
        };
        const ctx = {
            pluginId: meta.id,
            config,
            storage: storageClient,
            logger: {
                info: (...args) => console.log(`[Plugin:${meta.name}]`, ...args),
                warn: (...args) => console.warn(`[Plugin:${meta.name}]`, ...args),
                error: (...args) => console.error(`[Plugin:${meta.name}]`, ...args),
                debug: (...args) => console.debug(`[Plugin:${meta.name}]`, ...args),
            },
            saveConfig: async (newCfg) => {
                await this.updatePluginConfig(meta.id, newCfg);
            },
            registerCommand: (rule, handler) => {
                const normalizedRule = typeof rule === 'string' || rule instanceof RegExp
                    ? { match: rule }
                    : rule;
                instance.commands.push({ rule: normalizedRule, handler });
            },
            onPoke: (handler) => {
                instance.pokeHandlers.push(handler);
            },
            dispatchPipeline: async (event) => {
                if (this.messagePipelineHandler) {
                    await this.messagePipelineHandler(event);
                }
            },
            onMemberJoin: (handler) => {
                instance.memberJoinHandlers.push(handler);
            },
            onMemberLeave: (handler) => {
                instance.memberLeaveHandlers.push(handler);
            },
            onRequest: (handler) => {
                instance.requestHandlers.push(handler);
            },
            onRecall: (handler) => {
                instance.recallHandlers.push(handler);
            },
            registerAction: (actionName, handler) => {
                instance.actions.set(actionName, handler);
            },
            registerPanel: (options) => {
                if (!options || typeof options.handler !== 'function') {
                    throw new Error('registerPanel requires a handler(req, res, subPath) function');
                }
                const label = (options.label || '面板').trim() || '面板';
                const title = (options.title || label).trim() || label;
                instance.panel = { label, title, handler: options.handler };
            },
            registerAdapter: (name, adapter) => {
                instance.adapters.set(name, adapter);
                this.adapters.set(name, adapter);
                if (name === 'onebot') {
                    ;
                    globalThis.onebotClient = adapter;
                }
            },
            getAdapter: (name = 'onebot') => {
                return this.getAdapter(name);
            },
            get client() {
                return this.getAdapter('onebot');
            },
            registerService: (name, srv) => {
                instance.services.set(name, srv);
                this.registerService(name, srv);
            },
            getService: (name) => {
                return this.getService(name);
            },
            registerRenderer: (renderer) => {
                instance.services.set('renderer', renderer);
                this.registerService('renderer', renderer);
            },
            render: async (opts) => {
                const renderer = this.getService('renderer') || globalThis.chaiteRenderer;
                if (!renderer || typeof renderer.render !== 'function') {
                    throw new Error('当前系统未启用或未注册可用渲染服务 (可启用 service-renderer 插件)');
                }
                return renderer.render(opts);
            },
            registerMemoryProvider: (provider, setAsActive = true) => {
                const chaite = Chaite.getInstance();
                const mgr = chaite?.getMemoryManager?.();
                if (!mgr) {
                    throw new Error('MemoryManager 尚未初始化，无法注册自定义记忆提供者');
                }
                if (!provider || typeof provider.id !== 'string' || !provider.id.trim()) {
                    throw new Error('MemoryProvider 必须包含非空的 id 字段');
                }
                mgr.registerProvider(provider, setAsActive);
                instance.cleanupFns.push(() => {
                    try {
                        const currentMgr = Chaite.getInstance()?.getMemoryManager?.();
                        currentMgr?.unregisterProvider?.(provider.id);
                    }
                    catch { }
                });
            },
            getMemoryManager: () => {
                return Chaite.getInstance()?.getMemoryManager?.();
            },
            get services() {
                return this.services;
            },
            registerModelProvider: (name, provider) => {
                instance.modelProviders.set(name, provider);
            },
            registerMiddleware: (phase, handler) => {
                instance.middlewares.push({ phase, handler });
            },
            registerTool: (tool) => {
                instance.tools.push(tool);
            },
            registerSkill: (skillDef) => {
                try {
                    const chaite = Chaite.getInstance();
                    const registry = chaite?.getSkillRegistry?.();
                    const skillId = skillDef.id || skillDef.name;
                    if (registry) {
                        const inMemSkill = new InMemorySkillImpl({
                            id: skillId,
                            frontmatter: {
                                name: skillDef.name,
                                description: skillDef.description,
                                keywords: skillDef.keywords,
                                allowedTools: skillDef.allowedTools,
                                mcpServer: skillDef.mcpServer,
                                mcpTools: skillDef.mcpTools,
                                readonly: true,
                                source: 'plugin',
                            },
                            instructions: skillDef.instructions,
                            validate: skillDef.validate
                                ? (ctx) => {
                                    const evt = (ctx.event || ctx);
                                    return skillDef.validate(evt);
                                }
                                : undefined,
                        });
                        registry.registerDynamicSkill(inMemSkill);
                        instance.skills.push(skillId);
                    }
                }
                catch (err) {
                    console.warn(`[PluginManager] Failed to register dynamic skill "${skillDef.name}":`, err?.message || err);
                }
            },
            getGroupHistory: (groupId, limit = 30, formatted = false) => {
                if (formatted) {
                    return groupHistoryBuffer.getFormattedHistory(groupId, limit);
                }
                return groupHistoryBuffer.getRecentMessages(groupId, limit);
            },
            appendGroupFlow: (groupId, data) => {
                return groupHistoryBuffer.recordCustomMessage(groupId, data);
            },
            chat: async (event, options) => {
                if (!this.messagePipelineHandler) {
                    throw new Error('Chat pipeline handler is not initialized');
                }
                return this.messagePipelineHandler(event, options);
            },
            hooks: {
                onBuildProtocol: (hook) => {
                    this.protocolHooks.push(hook);
                    instance.cleanupFns.push(() => {
                        const idx = this.protocolHooks.indexOf(hook);
                        if (idx >= 0)
                            this.protocolHooks.splice(idx, 1);
                    });
                },
                onBuildRosterItem: (hook) => {
                    this.rosterHooks.push(hook);
                    instance.cleanupFns.push(() => {
                        const idx = this.rosterHooks.indexOf(hook);
                        if (idx >= 0)
                            this.rosterHooks.splice(idx, 1);
                    });
                },
                onFilterFlow: (hook) => {
                    this.flowHooks.push(hook);
                    instance.cleanupFns.push(() => {
                        const idx = this.flowHooks.indexOf(hook);
                        if (idx >= 0)
                            this.flowHooks.splice(idx, 1);
                    });
                },
            },
            onDestroy: (cleanupFn) => {
                instance.cleanupFns.push(cleanupFn);
            },
            emitMessage: async (evt) => {
                return this.emitMessage(evt);
            },
            cron: (cronExpression, handler) => {
                let job = null;
                try {
                    job = schedule.scheduleJob(cronExpression, async () => {
                        try {
                            await handler();
                        }
                        catch (e) {
                            console.error(`[Plugin:${meta.name}] Cron execution error:`, e);
                        }
                    });
                    if (!job) {
                        console.error(`[Plugin:${meta.name}] Failed to schedule job for cron rule: "${cronExpression}"`);
                    }
                }
                catch (e) {
                    console.error(`[Plugin:${meta.name}] Failed to register cron:`, e);
                }
                const cancel = () => {
                    if (job) {
                        try {
                            job.cancel();
                        }
                        catch (err) {
                            console.error(`[Plugin:${meta.name}] Error cancelling cron job:`, err);
                        }
                    }
                };
                instance.cronJobs.push(cancel);
                return cancel;
            },
        };
        const setupFn = mod.setup || (typeof mod.default === 'function' ? mod.default : mod.default?.setup);
        if (typeof setupFn === 'function') {
            await setupFn(ctx);
        }
    }
    getAllTools() {
        const list = [];
        for (const plugin of this.plugins.values()) {
            if (plugin.meta?.enabled && Array.isArray(plugin.tools)) {
                list.push(...plugin.tools);
            }
        }
        return list;
    }
    getPlugins() {
        return Array.from(this.plugins.values()).map((p) => {
            const existingSchema = (Array.isArray(p.meta.configSchema) ? p.meta.configSchema : []).map((f) => ({
                ...f,
                group: f.group || 'plugin',
            }));
            const existingKeys = new Set(existingSchema.map((f) => f.key));
            const extraCommonFields = COMMON_PLUGIN_SCHEMA_FIELDS.filter((f) => !existingKeys.has(f.key));
            return {
                ...p.meta,
                configSchema: [...existingSchema, ...extraCommonFields],
                panel: p.meta.enabled && p.panel ? { label: p.panel.label, title: p.panel.title } : undefined,
            };
        });
    }
    async handlePanelRequest(id, req, res, subPath) {
        const plugin = this.plugins.get(id);
        if (!plugin) {
            res.status(404).type('text/plain; charset=utf-8').send(`Plugin "${id}" not found`);
            return;
        }
        if (!plugin.meta.enabled) {
            res.status(403).type('text/plain; charset=utf-8').send(`Plugin "${id}" is disabled`);
            return;
        }
        if (!plugin.panel || typeof plugin.panel.handler !== 'function') {
            res.status(404).type('text/plain; charset=utf-8').send(`Plugin "${id}" does not register a web panel`);
            return;
        }
        const normalizedSubPath = subPath && subPath.startsWith('/') ? subPath : `/${subPath || ''}`;
        await plugin.panel.handler(req, res, normalizedSubPath);
    }
    async togglePlugin(id, enabled) {
        const plugin = this.plugins.get(id);
        if (!plugin)
            return false;
        plugin.meta.enabled = enabled;
        const state = this.loadState();
        state[id] = { enabled };
        this.saveState(state);
        if (enabled) {
            await this.initPluginModule(plugin, plugin.meta.entryPath, plugin.meta.config || {});
        }
        else {
            await this.clearInstanceResources(plugin);
        }
        return true;
    }
    async updatePluginConfig(id, newConfig) {
        const plugin = this.plugins.get(id);
        if (!plugin)
            return false;
        // 拍平由于意外嵌套的 { config: { config: ... } }
        let cleanedConfig = newConfig || {};
        while (cleanedConfig &&
            typeof cleanedConfig === 'object' &&
            'config' in cleanedConfig &&
            Object.keys(cleanedConfig).length === 1 &&
            typeof cleanedConfig.config === 'object' &&
            !Array.isArray(cleanedConfig.config)) {
            cleanedConfig = cleanedConfig.config;
        }
        plugin.meta.config = cleanedConfig;
        const pluginDir = path.dirname(plugin.meta.entryPath);
        const configPath = path.join(pluginDir, 'config.json');
        fs.writeFileSync(configPath, JSON.stringify(cleanedConfig, null, 2), 'utf-8');
        console.log(`[PluginManager] Updated config for plugin "${id}"`);
        if (plugin.meta.enabled) {
            await this.initPluginModule(plugin, plugin.meta.entryPath, cleanedConfig);
        }
        return true;
    }
    async reloadPlugin(id) {
        const plugin = this.plugins.get(id);
        if (!plugin)
            return false;
        console.log(`[PluginManager] Reloading plugin "${id}"...`);
        await this.clearInstanceResources(plugin);
        if (plugin.meta.enabled) {
            // 重新读取磁盘上的最新 config.json 与 schema.json
            const pluginDir = path.dirname(plugin.meta.entryPath);
            const configPath = path.join(pluginDir, 'config.json');
            let cfg = {};
            if (fs.existsSync(configPath)) {
                try {
                    cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                }
                catch { }
            }
            plugin.meta.config = cfg;
            const schemaPath = path.join(pluginDir, 'schema.json');
            if (fs.existsSync(schemaPath)) {
                try {
                    plugin.meta.configSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
                }
                catch { }
            }
            await this.initPluginModule(plugin, plugin.meta.entryPath, cfg);
        }
        return true;
    }
    getPluginCode(id) {
        const plugin = this.plugins.get(id);
        if (!plugin || plugin.meta.type !== 'single-file')
            return null;
        if (!fs.existsSync(plugin.meta.entryPath))
            return null;
        return fs.readFileSync(plugin.meta.entryPath, 'utf-8');
    }
    async savePluginCode(id, code) {
        let plugin = this.plugins.get(id);
        let pluginDir;
        let filePath;
        if (plugin) {
            filePath = plugin.meta.entryPath;
            pluginDir = path.dirname(filePath);
        }
        else {
            const safeId = String(id || '').trim();
            if (!/^[a-zA-Z0-9_-]+$/.test(safeId)) {
                throw new Error('Invalid plugin id: only alphanumeric, "_" and "-" are allowed');
            }
            const scriptsRoot = path.resolve(this.scriptsDir);
            pluginDir = path.resolve(scriptsRoot, safeId);
            if (!pluginDir.startsWith(scriptsRoot + path.sep)) {
                throw new Error('Invalid plugin id: resolved path escapes scripts directory');
            }
            if (!fs.existsSync(pluginDir)) {
                fs.mkdirSync(pluginDir, { recursive: true });
            }
            filePath = path.join(pluginDir, 'index.js');
            const cfgPath = path.join(pluginDir, 'config.json');
            if (!fs.existsSync(cfgPath)) {
                fs.writeFileSync(cfgPath, '{}', 'utf-8');
            }
        }
        fs.writeFileSync(filePath, code, 'utf-8');
        if (!plugin) {
            await this.loadScriptPluginDir(id, pluginDir, true);
        }
        else {
            await this.reloadPlugin(id);
        }
        return true;
    }
    // 导出插件（支持纯 js 或包含 config.json 的 zip）
    async exportPlugin(id, includeConfig = true, format = 'zip') {
        const plugin = this.plugins.get(id);
        if (!plugin)
            throw new Error(`插件 ${id} 不存在`);
        const pluginDir = path.dirname(plugin.meta.entryPath);
        if (format === 'raw' && plugin.meta.type === 'single-file') {
            const code = fs.readFileSync(plugin.meta.entryPath);
            return { filename: `${id}.js`, buffer: code };
        }
        const zip = new JSZip();
        const excludes = ['node_modules', '.git', '.cache', '.DS_Store'];
        if (!includeConfig)
            excludes.push('config.json');
        const addFilesRecursively = (currentDir, zipFolder) => {
            const entries = fs.readdirSync(currentDir, { withFileTypes: true });
            for (const entry of entries) {
                if (excludes.includes(entry.name))
                    continue;
                if (entry.name.startsWith('.tmp_'))
                    continue;
                const fullPath = path.join(currentDir, entry.name);
                if (entry.isDirectory()) {
                    const subFolder = zipFolder.folder(entry.name);
                    if (subFolder)
                        addFilesRecursively(fullPath, subFolder);
                }
                else if (entry.isFile()) {
                    zipFolder.file(entry.name, fs.readFileSync(fullPath));
                }
            }
        };
        addFilesRecursively(pluginDir, zip);
        const buffer = await zip.generateAsync({
            type: 'nodebuffer',
            compression: 'DEFLATE',
            compressionOptions: { level: 6 },
        });
        return { filename: `${id}.zip`, buffer };
    }
    // 导入插件
    async importPlugin(targetType, filename, buffer, options) {
        const isZip = filename.endsWith('.zip');
        const rawId = (options?.customId || path.parse(filename).name).replace(/[^a-zA-Z0-9_-]/g, '');
        let pluginId = rawId || `imported_${Date.now()}`;
        // 检查是否存在同名插件
        if (this.plugins.has(pluginId) && !options?.overwrite) {
            throw new Error(`PLUGIN_CONFLICT:${pluginId}`);
        }
        const wasOverwritten = this.plugins.has(pluginId);
        if (wasOverwritten) {
            // 覆盖前先释放旧实例资源
            const oldPlugin = this.plugins.get(pluginId);
            if (oldPlugin)
                await this.clearInstanceResources(oldPlugin);
        }
        if (targetType === 'single-file' && !isZip) {
            // 单纯上传了 .js 文件 -> 存入 scripts/<id>/
            const targetDir = path.join(this.scriptsDir, pluginId);
            if (!fs.existsSync(targetDir))
                fs.mkdirSync(targetDir, { recursive: true });
            fs.writeFileSync(path.join(targetDir, 'index.js'), buffer);
            const cfgPath = path.join(targetDir, 'config.json');
            if (!fs.existsSync(cfgPath))
                fs.writeFileSync(cfgPath, '{}', 'utf-8');
            await this.loadScriptPluginDir(pluginId, targetDir, true);
            return { id: pluginId, overwritten: wasOverwritten };
        }
        const destDir = targetType === 'directory'
            ? path.join(this.appsDir, pluginId)
            : path.join(this.scriptsDir, pluginId);
        if (fs.existsSync(destDir)) {
            fs.rmSync(destDir, { recursive: true, force: true });
        }
        fs.mkdirSync(destDir, { recursive: true });
        const zip = await JSZip.loadAsync(buffer);
        const zipEntries = Object.entries(zip.files);
        // 检查是否所有文件都在同一个外层包裹目录下（如 my-plugin/index.js）
        const topLevelDirs = new Set();
        let hasRootFiles = false;
        for (const [name, entry] of zipEntries) {
            const parts = name.split('/').filter(Boolean);
            if (parts.length > 0) {
                if (parts.length === 1 && !entry.dir) {
                    hasRootFiles = true;
                }
                else {
                    topLevelDirs.add(parts[0]);
                }
            }
        }
        const shouldStripPrefix = !hasRootFiles && topLevelDirs.size === 1;
        const stripPrefix = shouldStripPrefix ? `${Array.from(topLevelDirs)[0]}/` : '';
        for (const [relPath, fileEntry] of zipEntries) {
            let normalizedPath = relPath;
            if (stripPrefix && normalizedPath.startsWith(stripPrefix)) {
                normalizedPath = normalizedPath.slice(stripPrefix.length);
            }
            if (!normalizedPath || normalizedPath === '/')
                continue;
            // 安全防范 Zip Slip
            const safeRelPath = path.normalize(normalizedPath).replace(/^(\.\.(\/|\\|$))+/, '');
            const resolvedDest = path.resolve(destDir);
            const fullDestPath = path.resolve(resolvedDest, safeRelPath);
            if (fullDestPath !== resolvedDest && !fullDestPath.startsWith(resolvedDest + path.sep))
                continue;
            if (fileEntry.dir) {
                if (!fs.existsSync(fullDestPath)) {
                    fs.mkdirSync(fullDestPath, { recursive: true });
                }
            }
            else {
                const parentDir = path.dirname(fullDestPath);
                if (!fs.existsSync(parentDir)) {
                    fs.mkdirSync(parentDir, { recursive: true });
                }
                const fileContent = await fileEntry.async('nodebuffer');
                fs.writeFileSync(fullDestPath, fileContent);
            }
        }
        // 确保有 config.json
        const cfg = path.join(destDir, 'config.json');
        if (!fs.existsSync(cfg))
            fs.writeFileSync(cfg, '{}', 'utf-8');
        if (targetType === 'directory') {
            await this.loadDirectoryPlugin(pluginId, destDir, true);
        }
        else {
            await this.loadScriptPluginDir(pluginId, destDir, true);
        }
        return { id: pluginId, overwritten: wasOverwritten };
    }
    // 删除插件
    async deletePlugin(id, keepConfig = true) {
        const plugin = this.plugins.get(id);
        if (!plugin)
            return false;
        console.log(`[PluginManager] Deleting plugin "${id}", keepConfig = ${keepConfig}`);
        // 1. 释放运行时资源（定时器、事件总线、指令等）
        await this.clearInstanceResources(plugin);
        // 2. 移除内存映射
        this.plugins.delete(id);
        // 3. 保存启用状态记录
        const state = this.loadState();
        if (state[id]) {
            delete state[id];
            this.saveState(state);
        }
        // 4. 清理影子运行时目录
        const runtimeShadowDir = path.join(this.cacheDir, id);
        if (fs.existsSync(runtimeShadowDir)) {
            try {
                fs.rmSync(runtimeShadowDir, { recursive: true, force: true });
            }
            catch (e) {
                console.warn(`[PluginManager] Failed to clean runtime cache for ${id}:`, e.message);
            }
        }
        // 5. 处理物理目录与配置保存
        const pluginDir = path.dirname(plugin.meta.entryPath);
        if (fs.existsSync(pluginDir)) {
            try {
                if (keepConfig) {
                    const cfgPath = path.join(pluginDir, 'config.json');
                    if (fs.existsSync(cfgPath) && this.kvStorage) {
                        try {
                            const fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
                            const scoped = this.kvStorage.createScopedClient(id);
                            for (const [k, v] of Object.entries(fileCfg)) {
                                await scoped.set(k, v);
                            }
                        }
                        catch { }
                    }
                }
                fs.rmSync(pluginDir, { recursive: true, force: true });
            }
            catch (e) {
                console.error(`[PluginManager] Failed to remove plugin directory "${pluginDir}":`, e);
            }
        }
        // 6. 不保留配置时，彻底清空持久化数据库
        if (!keepConfig && this.kvStorage) {
            try {
                await this.kvStorage.createScopedClient(id).clear();
                console.log(`[PluginManager] Cleared stored configuration in DB for plugin "${id}"`);
            }
            catch (e) {
                console.warn(`[PluginManager] Failed to clear KV storage for ${id}:`, e.message);
            }
        }
        return true;
    }
    // 重置插件配置为初始默认值
    async resetPluginConfig(id) {
        const plugin = this.plugins.get(id);
        if (!plugin)
            throw new Error(`插件 "${id}" 不存在`);
        // 1. 清空 KV Storage
        if (this.kvStorage) {
            await this.kvStorage.createScopedClient(id).clear();
        }
        // 2. 从 schema 中提取默认值
        const schema = plugin.meta.configSchema || [];
        const defaultConfig = {};
        for (const item of schema) {
            if (item && item.key && item.default !== undefined) {
                defaultConfig[item.key] = item.default;
            }
        }
        // 3. 写入文件系统 config.json
        const pluginDir = path.dirname(plugin.meta.entryPath);
        const configPath = path.join(pluginDir, 'config.json');
        fs.writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2), 'utf-8');
        // 4. 更新内存中的 config
        plugin.meta.config = { ...defaultConfig };
        // 5. 若已启用则热重载
        if (plugin.meta.enabled) {
            await this.initPluginModule(plugin, plugin.meta.entryPath, defaultConfig);
        }
        console.log(`[PluginManager] Reset configuration for plugin "${id}" to defaults`);
        return defaultConfig;
    }
    applyProtocolHooks(protocol, ctx) {
        let result = protocol;
        for (const hook of this.protocolHooks) {
            try {
                result = hook(result, ctx) || result;
            }
            catch (err) {
                console.warn('[PluginManager] protocol hook error:', err.message);
            }
        }
        return result;
    }
    applyRosterHooks(member, defaultStr, ctx) {
        let result = defaultStr;
        for (const hook of this.rosterHooks) {
            try {
                result = hook(member, result, ctx) || result;
            }
            catch (err) {
                console.warn('[PluginManager] roster hook error:', err.message);
            }
        }
        return result;
    }
    applyFlowHooks(msg, ctx) {
        for (const hook of this.flowHooks) {
            try {
                if (!hook(msg, ctx))
                    return false;
            }
            catch (err) {
                console.warn('[PluginManager] flow hook error:', err.message);
            }
        }
        return true;
    }
    setMessagePipelineHandler(handler) {
        this.messagePipelineHandler = handler;
    }
    async emitMessage(event) {
        const handled = await this.dispatchCommand(event);
        if (handled)
            return true;
        // 戳一戳事件：完全交由 poke 插件管控（含开关与群/用户黑白名单）；
        // 仅当插件在 AI 模式下显式标记 _pokeAiTriggered 后，才放行进入核心流水线唤醒 AI 模型
        if (event.isPoke) {
            if (!event.isSelfPoke || !event._pokeAiTriggered) {
                return false;
            }
            if (this.messagePipelineHandler) {
                await this.messagePipelineHandler(event);
                return true;
            }
            return false;
        }
        // 非普通聊天消息（例如群成员变动、加好友/群申请、撤回等通知事件），
        // 若未被插件拦截消费，直接结束，绝不流入 AI 对话/随机概率触发流水线
        if (event.eventType && event.eventType !== 'message') {
            return false;
        }
        if (this.messagePipelineHandler) {
            await this.messagePipelineHandler(event);
            return true;
        }
        return false;
    }
    parseListConfig(val) {
        if (!val)
            return [];
        if (Array.isArray(val))
            return val.map(String).map((s) => s.trim()).filter(Boolean);
        if (typeof val === 'string') {
            return val.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
        }
        return [];
    }
    isBlockedByPluginCommonConfig(plugin, event) {
        const cfg = plugin.meta.config || {};
        // 1. 群聊黑白名单判断
        if (event.isGroup && event.groupId) {
            const gId = String(event.groupId);
            const whiteGroups = this.parseListConfig(cfg.whiteGroups);
            if (whiteGroups.length > 0 && !whiteGroups.includes(gId)) {
                return true;
            }
            const blackGroups = this.parseListConfig(cfg.blackGroups);
            if (blackGroups.length > 0 && blackGroups.includes(gId)) {
                return true;
            }
        }
        // 2. 用户黑白名单判断
        if (event.userId) {
            const uId = String(event.userId);
            const whiteUsers = this.parseListConfig(cfg.whiteUsers);
            if (whiteUsers.length > 0 && !whiteUsers.includes(uId)) {
                return true;
            }
            const blackUsers = this.parseListConfig(cfg.blackUsers);
            if (blackUsers.length > 0 && blackUsers.includes(uId)) {
                return true;
            }
        }
        // 3. 自定义前缀判断（若配置了 customPrefix，则仅当输入满足该前缀时触发）
        if (cfg.customPrefix && typeof cfg.customPrefix === 'string' && cfg.customPrefix.trim()) {
            const prefix = cfg.customPrefix.trim();
            if (!event.text.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }
    // 消息指令分发
    async dispatchCommand(event) {
        const cleanText = event.text;
        for (const plugin of this.plugins.values()) {
            if (!plugin.meta.enabled)
                continue;
            if (this.isBlockedByPluginCommonConfig(plugin, event))
                continue;
            // 1. 响应戳一戳专用处理器
            if (event.isPoke && plugin.pokeHandlers.length > 0) {
                for (const handler of plugin.pokeHandlers) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false)
                            return true;
                    }
                    catch (err) {
                        console.error(`[PluginManager] Poke error in "${plugin.meta.name}":`, err);
                        return true;
                    }
                }
            }
            // 2. 响应群成员变动事件 (加入/退出)
            if (event.eventType === 'member_join' && plugin.memberJoinHandlers.length > 0) {
                for (const handler of plugin.memberJoinHandlers) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false)
                            return true;
                    }
                    catch (err) {
                        console.error(`[PluginManager] MemberJoin error in "${plugin.meta.name}":`, err);
                        return true;
                    }
                }
            }
            if (event.eventType === 'member_leave' && plugin.memberLeaveHandlers.length > 0) {
                for (const handler of plugin.memberLeaveHandlers) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false)
                            return true;
                    }
                    catch (err) {
                        console.error(`[PluginManager] MemberLeave error in "${plugin.meta.name}":`, err);
                        return true;
                    }
                }
            }
            // 3. 响应加好友/加群申请审批事件
            if (event.eventType === 'request' && plugin.requestHandlers.length > 0) {
                for (const handler of plugin.requestHandlers) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false)
                            return true;
                    }
                    catch (err) {
                        console.error(`[PluginManager] Request error in "${plugin.meta.name}":`, err);
                        return true;
                    }
                }
            }
            // 4. 响应消息撤回事件
            if (event.eventType === 'recall' && plugin.recallHandlers.length > 0) {
                for (const handler of plugin.recallHandlers) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false)
                            return true;
                    }
                    catch (err) {
                        console.error(`[PluginManager] Recall error in "${plugin.meta.name}":`, err);
                        return true;
                    }
                }
            }
            // 若为非消息类事件，则不继续进入文本指令匹配
            const evtType = event.eventType || 'message';
            if (evtType !== 'message') {
                continue;
            }
            for (const { rule, handler } of plugin.commands) {
                let matched = false;
                if (typeof rule.match === 'string') {
                    if (cleanText === rule.match) {
                        matched = true;
                        event.command = rule.match;
                        event.args = '';
                    }
                    else if (cleanText.startsWith(`${rule.match} `) || cleanText.startsWith(`${rule.match}\n`)) {
                        matched = true;
                        event.command = rule.match;
                        event.args = cleanText.slice(rule.match.length).trim();
                    }
                }
                else if (rule.match instanceof RegExp) {
                    const m = rule.match.exec(cleanText);
                    if (m) {
                        matched = true;
                        event.command = m[0];
                        event.args = cleanText.slice(m.index + m[0].length).trim();
                    }
                }
                if (matched) {
                    try {
                        const intercepted = await handler(event);
                        if (intercepted !== false) {
                            return true;
                        }
                    }
                    catch (err) {
                        console.error(`[PluginManager] Error executing command in plugin "${plugin.meta.name}":`, err);
                        await event.reply(`[插件异常] ${plugin.meta.name}: ${err?.message || err}`);
                        return true;
                    }
                }
            }
        }
        return false;
    }
    async dispatchMiddleware(phase, ctx) {
        for (const plugin of this.plugins.values()) {
            if (!plugin.meta.enabled)
                continue;
            for (const item of plugin.middlewares) {
                if (item.phase === phase) {
                    try {
                        const result = await item.handler(ctx);
                        if (result === false)
                            return false;
                    }
                    catch (err) {
                        console.error(`[PluginManager] Middleware error in plugin "${plugin.meta.name}":`, err);
                    }
                }
            }
        }
        return true;
    }
    async triggerAction(pluginId, actionName, payload) {
        const plugin = this.plugins.get(pluginId);
        if (!plugin) {
            throw new Error(`插件 "${pluginId}" 不存在`);
        }
        const handler = plugin.actions.get(actionName);
        if (!handler) {
            throw new Error(`插件 "${plugin.meta.name}" 未注册动作 "${actionName}"`);
        }
        const res = await handler(payload);
        if (res && typeof res === 'object' && 'success' in res) {
            return res;
        }
        return { success: true, message: '执行成功', data: res };
    }
}
