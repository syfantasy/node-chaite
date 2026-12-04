import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Chaite, ChaiteContext, ChaiteResponse } from '../index.js';
import { asyncLocalStorage, extractClassName } from '../utils/index.js';
const router = express.Router();
function paginate(items, req) {
    const page = Math.max(1, parseInt(req.query['page']) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query['pageSize']) || 20));
    return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
}
async function wrap(res, fn) {
    try {
        const data = await fn();
        if (!res.headersSent)
            res.status(200).json(ChaiteResponse.ok(data));
    }
    catch (e) {
        if (!res.headersSent) {
            Chaite.getInstance().getLogger().error(e);
            res.status(500).json(ChaiteResponse.fail(null, e instanceof Error ? e.message : 'Unknown error'));
        }
    }
}
// ─── Local CRUD ───────────────────────────────────────────────────────────────
/** GET /api/processors/list?name=xxx&type=pre|post&page=1&pageSize=20 */
router.get('/list', (req, res) => {
    wrap(res, async () => {
        let items = await Chaite.getInstance().getProcessorsManager().listInstances();
        const name = req.query['name'];
        const type = req.query['type'];
        if (name)
            items = items.filter(p => p.name.includes(name));
        if (type)
            items = items.filter(p => p.type === type);
        return paginate(items, req);
    });
});
function resolveProcessorConfigPath(processorName) {
    const cwd = process.cwd();
    const safeName = processorName.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
    const specificDir = path.join(cwd, 'data', safeName);
    const specificFile = path.join(specificDir, 'config.json');
    if (fs.existsSync(specificFile)) {
        return { dir: specificDir, filePath: specificFile };
    }
    const defaultDir = path.join(cwd, 'data', 'processors_config');
    return { dir: defaultDir, filePath: path.join(defaultDir, `${safeName}.json`) };
}
function detectPluginManagedProcessor(processorName) {
    try {
        const gPluginMgr = globalThis.chaitePluginManager;
        if (gPluginMgr && typeof gPluginMgr.getPlugins === 'function') {
            const plugins = gPluginMgr.getPlugins() || [];
            for (const p of plugins) {
                const loaded = gPluginMgr.plugins?.get(p.id);
                const list = [...(loaded?.processors || []), ...(loaded?.preProcessors || []), ...(loaded?.postProcessors || [])];
                if (list.some((item) => item?.name === processorName)) {
                    return p.name || p.id;
                }
            }
        }
    }
    catch { }
    return null;
}
/** GET /api/processors/:id/config — 获取处理器独立的配置文件 */
router.get('/:id/config', (req, res) => {
    wrap(res, async () => {
        const mgr = Chaite.getInstance().getProcessorsManager();
        const dto = await mgr.getInstanceT(req.params.id);
        if (!dto)
            throw new Error('Processor not found');
        const { filePath } = resolveProcessorConfigPath(dto.name);
        let rawText = '';
        let config = null;
        if (fs.existsSync(filePath)) {
            rawText = fs.readFileSync(filePath, 'utf-8');
            try {
                config = JSON.parse(rawText);
            }
            catch {
                config = null;
            }
        }
        else {
            config = dto.config || dto.extraData?.config || {};
            rawText = JSON.stringify(config, null, 2);
        }
        const relativePath = path.relative(process.cwd(), filePath);
        let schema = null;
        try {
            const processor = (await mgr.getInstance(dto.name)) || (await mgr.getInstance(extractClassName(dto.code || '') || ''));
            schema = processor?.configSchema || dto?.configSchema || null;
        }
        catch {
            schema = null;
        }
        const managedByPlugin = detectPluginManagedProcessor(dto.name);
        // 自动按 configSchema 补全缺失默认配置项
        if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
            if (!config || typeof config !== 'object' || Array.isArray(config)) {
                config = {};
            }
            let patched = false;
            for (const [key, meta] of Object.entries(schema)) {
                if (config[key] === undefined) {
                    if (meta && meta.default !== undefined) {
                        config[key] = meta.default;
                    }
                    else if (meta?.type === 'number' && meta.placeholder !== undefined && meta.placeholder !== '' && Number.isFinite(Number(meta.placeholder))) {
                        config[key] = Number(meta.placeholder);
                    }
                    else if (meta?.type === 'boolean' || meta?.type === 'switch') {
                        config[key] = false;
                    }
                    else {
                        config[key] = '';
                    }
                    patched = true;
                }
            }
            if (patched) {
                rawText = JSON.stringify(config, null, 2);
            }
        }
        return { filePath: relativePath, rawText, config, schema, managedByPlugin };
    });
});
/** POST /api/processors/:id/config — 保存处理器独立的配置文件 */
router.post('/:id/config', (req, res) => {
    wrap(res, async () => {
        const mgr = Chaite.getInstance().getProcessorsManager();
        const dto = await mgr.getInstanceT(req.params.id);
        if (!dto)
            throw new Error('Processor not found');
        const managedByPlugin = detectPluginManagedProcessor(dto.name);
        if (managedByPlugin) {
            throw new Error(`该处理器由插件【${managedByPlugin}】统一托管，请前往【插件管理】修改配置`);
        }
        const { dir, filePath } = resolveProcessorConfigPath(dto.name);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        let textToSave = req.body.rawText;
        let parsedConfig = req.body.config;
        if (textToSave != null) {
            try {
                parsedConfig = JSON.parse(textToSave);
                textToSave = JSON.stringify(parsedConfig, null, 2);
            }
            catch (err) {
                throw new Error(`JSON 格式错误: ${err?.message || err}`);
            }
        }
        else if (parsedConfig != null) {
            textToSave = JSON.stringify(parsedConfig, null, 2);
        }
        else {
            textToSave = '{}';
            parsedConfig = {};
        }
        fs.writeFileSync(filePath, textToSave, 'utf-8');
        // 同步内存中的 live 实例 config
        try {
            const processor = (await mgr.getInstance(dto.name)) || (await mgr.getInstance(extractClassName(dto.code || '') || ''));
            if (processor) {
                ;
                processor.config = parsedConfig;
            }
        }
        catch { }
        const relativePath = path.relative(process.cwd(), filePath);
        return { success: true, filePath: relativePath, config: parsedConfig, rawText: textToSave };
    });
});
/** POST /api/processors/:id/test — process a synthetic message in the live runtime. */
router.post('/:id/test', (req, res) => {
    wrap(res, async () => {
        const chaite = Chaite.getInstance();
        const mgr = chaite.getProcessorsManager();
        const dto = await mgr.getInstanceT(req.params.id);
        if (!dto)
            throw new Error('Processor not found');
        const processor = (await mgr.getInstance(dto.name)) || (await mgr.getInstance(extractClassName(dto.code || '') || ''));
        if (!processor)
            throw new Error(`处理器“${dto.name}”尚未被运行时加载，请保存后稍候再试`);
        if (!req.body.message || req.body.message.role !== (dto.type === 'pre' ? 'user' : 'assistant')) {
            throw new Error(dto.type === 'pre' ? '前处理器需要 user 消息' : '后处理器需要 assistant 消息');
        }
        const context = new ChaiteContext(chaite.getLogger());
        context.setChaite(chaite);
        context.setHistoryMessages(req.body.history || []);
        if (req.body.presetId) {
            try {
                const preset = await chaite.getChatPresetManager()?.getInstance(req.body.presetId);
                context.presetId = preset?.id || req.body.presetId;
                context.presetName = preset?.name;
            }
            catch {
                context.presetId = req.body.presetId;
            }
        }
        context.setEvent({
            sender: { user_id: req.body.userId || 'console-test', nickname: 'Console Test' },
            group: req.body.groupId ? { group_id: req.body.groupId } : undefined,
            raw_message: '[管理面板处理器测试]',
        });
        const before = structuredClone(req.body.message);
        const startedAt = Date.now();
        const runnable = processor;
        const after = await asyncLocalStorage.run(context, () => runnable.process(structuredClone(req.body.message), context));
        return { processor: dto.name, type: dto.type, before, after, durationMs: Date.now() - startedAt };
    });
});
/** POST /api/processors — create */
router.post('/', (req, res) => {
    wrap(res, async () => {
        const id = await Chaite.getInstance().getProcessorsManager().addInstance(req.body);
        return { ...req.body, id };
    });
});
/** PUT /api/processors/:id — full update */
router.put('/:id', (req, res) => {
    wrap(res, async () => {
        const mgr = Chaite.getInstance().getProcessorsManager();
        const existing = await mgr.getInstanceT(req.params.id);
        if (!existing) {
            res.status(404).json(ChaiteResponse.fail(null, 'Processor not found'));
            return null;
        }
        const body = { ...req.body, id: req.params.id };
        const id = await mgr.upsertInstanceT(body);
        return { ...body, id };
    });
});
/** GET /api/processors/:id */
router.get('/:id', (req, res) => {
    wrap(res, async () => {
        const processor = await Chaite.getInstance().getProcessorsManager().getInstanceT(req.params.id);
        if (!processor) {
            res.status(404).json(ChaiteResponse.fail(null, 'Processor not found'));
            return null;
        }
        return processor;
    });
});
/** DELETE /api/processors/:id */
router.delete('/:id', (req, res) => {
    wrap(res, async () => {
        const mgr = Chaite.getInstance().getProcessorsManager();
        const existing = await mgr.getInstanceT(req.params.id);
        if (!existing) {
            res.status(404).json(ChaiteResponse.fail(null, 'Processor not found'));
            return null;
        }
        await mgr.deleteInstance(req.params.id);
        return { deleted: true };
    });
});
// ─── Cloud sync ───────────────────────────────────────────────────────────────
router.post('/upload', (req, res) => {
    wrap(res, () => Chaite.getInstance().getProcessorsManager().shareToCloud(req.body.id));
});
router.post('/download', (req, res) => {
    wrap(res, async () => {
        const manager = Chaite.getInstance().getProcessorsManager();
        const processor = await manager.getFromCloud(req.body.id);
        if (!processor) {
            res.status(404).json(ChaiteResponse.fail(null, 'Processor not found in cloud'));
            return null;
        }
        processor.cloudId = processor.id;
        const existing = await manager.getInstanceTByCloudId(processor.cloudId);
        if (existing.length > 0) {
            if (existing[0].code === processor.code) {
                res.status(400).json(ChaiteResponse.fail(null, '处理器已是最新版本'));
                return null;
            }
            processor.id = existing[0].id;
        }
        else {
            processor.id = '';
        }
        const id = await manager.upsertInstanceT(processor);
        return { ...processor, id };
    });
});
router.post('/list-cloud', (req, res) => {
    wrap(res, () => Chaite.getInstance().getProcessorsManager().listFromCloud(req.body.filter || {}, req.body.query, req.body.options || {}));
});
export default router;
