import fs from 'node:fs'
import path from 'node:path'
import { CustomTool, Chaite, ChaiteContext, createClient } from 'chaite'
import sharp from 'sharp'

async function splitLongImageIfNeeded(base64, mimeType) {
  try {
    const buf = Buffer.from(base64, 'base64')
    const img = sharp(buf, { failOn: 'none' }).rotate()
    const meta = await img.metadata()
    const w = meta.width || 0
    const h = meta.height || 0
    if (!w || !h || h / w <= 3 || h <= 2500) {
      return [{ base64, mimeType }]
    }

    // 宽度超过 1280 时先等比缩到 1280，保证文字清晰且控制单张体积
    const targetW = w > 1280 ? 1280 : w
    const targetH = w > 1280 ? Math.round((h * 1280) / w) : h
    const resizedBuf = w > 1280
      ? await img.resize(targetW, targetH).toBuffer()
      : await img.toBuffer()

    const sliceH = 1600
    const overlap = 120
    const step = sliceH - overlap
    const maxSlices = 6
    const slices = []

    for (let top = 0, idx = 0; top < targetH && idx < maxSlices; top += step, idx++) {
      const extractH = Math.min(sliceH, targetH - top)
      if (extractH < 100 && slices.length > 0) break
      let p = sharp(resizedBuf).extract({ left: 0, top, width: targetW, height: extractH })
      if (meta.hasAlpha) p = p.flatten({ background: '#ffffff' })
      const out = await p.jpeg({ quality: 85 }).toBuffer()
      slices.push({ base64: out.toString('base64'), mimeType: 'image/jpeg' })
      if (top + extractH >= targetH) break
    }

    return slices.length > 0 ? slices : [{ base64, mimeType }]
  } catch {
    return [{ base64, mimeType }]
  }
}

function extractImageRefs(args = {}) {
  const raw = []
  const pushVal = (val) => {
    if (val === undefined || val === null) return
    if (Array.isArray(val)) {
      for (const item of val) pushVal(item)
      return
    }
    const str = String(val).trim()
    if (!str) return
    const matches = str.match(/img_[0-9a-zA-Z_]+/g)
    if (matches && matches.length > 0) {
      for (const m of matches) raw.push(m)
      return
    }
    for (const part of str.split(/[,，\s;；|]+/)) {
      const cleaned = part.trim().replace(/^ref:/i, '').replace(/^\[|\]$/g, '')
      if (cleaned) raw.push(cleaned)
    }
  }
  pushVal(args.refs ?? args.image_refs ?? args.imageRefs)
  pushVal(args.ref ?? args.image_ref ?? args.imageRef)
  return [...new Set(raw)]
}

function readToolConfig() {
  const candidates = [
    path.join(process.cwd(), 'data', 'ask_about_image', 'config.json'),
    path.join(process.cwd(), 'data', 'tools_config', 'ask_about_image.json')
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'))
    } catch {}
  }
  return {}
}

export default class AskAboutImage extends CustomTool {
  configSchema = {
    max_batch_images: {
      type: 'number',
      label: '单次批量识图上限 (1-8)',
      description: 'ask_about_image 单次调用最多允许同时查看的图片数量，默认 4',
      placeholder: '4'
    }
  }

  constructor() {
    super()
    this.name = 'ask_about_image'
    this.function = {
      name: 'ask_about_image',
      description: `查看并描述聊天上下文中的单张或多张图片原图（在上下文中以 [图片 ref:xxx] 标记显示）。同时查看或对比多张图片时请优先使用 image_refs 数组（单次上限可配置，默认 4 张），避免循环多次调用；单图可使用 image_ref。

【核心使用规范】：
1. 若当前对话中你已经能直接看清图片内容和文字细节，请直接作答，不要多此一举调用本工具。
2. 本工具适用于以下两种情况：
   - 上下文中的图片因压缩导致小字模糊、拍屏反光或细节看不清，需要查看【原图高清细节】；
   - 因上下文长度截断等原因看不到画面、仅在文本流中看到 [图片 ref:xxx] 占位符，或当前模型无直接识图能力。
3. 默认直接发送原图；若调用时因图片体积或分辨率超出模型限制而报错，请根据返回的报错信息传入 max_dimension（如 2048、1600、1280）和/或 quality（如 80、70）压缩后重试。`,
      parameters: {
        type: 'object',
        properties: {
          image_refs: {
            type: 'array',
            items: { type: 'string' },
            description: '批量查看的图片引用 ID 数组（例如 ["img_aaa", "img_bbb"]），默认单次最多 4 张，适合多图对比或同时识字。'
          },
          image_ref: {
            type: 'string',
            description: '单张图片引用 ID，即上下文 [图片 ref:xxx] 标记中的 xxx（例如 img_19c89e66，兼容单图调用）。'
          },
          question: {
            type: 'string',
            description: '你想了解图片的具体方面（如"图中的小字写了什么"、"对比两张图的区别"等）。留空则获得整体画面描述。'
          },
          max_dimension: {
            type: 'number',
            description: '可选。限制图片长边最大像素（如 2048、1600、1280）。默认不传以发送原图；仅当原图超出模型规格报错时传入此参数压缩重试。'
          },
          quality: {
            type: 'number',
            description: '可选。JPEG 压缩质量（1-100，默认 80），仅在传入 maxDimension 时生效。'
          }
        },
        required: []
      }
    }
  }

  async run(args = {}, context) {
    const { question, quality } = args || {}
    const maxDimension = args?.max_dimension ?? args?.maxDimension
    const allRefs = extractImageRefs(args)
    if (allRefs.length === 0) {
      return '错误：未提供有效的 image_ref 或 image_refs 参数。请从上下文 [图片 ref:xxx] 标记中获取有效的 ref。'
    }

    const store = globalThis.mediaRefStore
    if (!store) {
      return '系统错误：媒体引用存储未就绪。'
    }

    const cfg = readToolConfig()
    const rawMax = Number(cfg.max_batch_images)
    const MAX_REFS = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(Math.max(Math.floor(rawMax), 1), 8) : 4
    const truncated = Math.max(0, allRefs.length - MAX_REFS)
    const targetRefs = allRefs.slice(0, MAX_REFS)

    try {
      const onebot = globalThis.onebotClient
      const resolveOpts = maxDimension && Number(maxDimension) > 0
        ? {
            maxDimension: Math.round(Number(maxDimension)),
            quality: quality && Number(quality) > 0 ? Math.min(100, Math.max(1, Math.round(Number(quality)))) : 80
          }
        : { raw: true }

      const resolvedEntries = await Promise.all(
        targetRefs.map(async (cleanRef) => {
          const resolved = await store.resolveImage(cleanRef, onebot, resolveOpts)
          if (!resolved || !resolved.base64) {
            return { ref: cleanRef, ok: false }
          }
          const slices = await splitLongImageIfNeeded(resolved.base64, resolved.mimeType)
          return { ref: cleanRef, ok: true, mimeType: resolved.mimeType, slices }
        })
      )

      const okEntries = resolvedEntries.filter((e) => e.ok)
      const missingRefs = resolvedEntries.filter((e) => !e.ok).map((e) => e.ref)

      if (okEntries.length === 0) {
        return `未在缓存中找到图片 ${missingRefs.join(', ')}，图片可能已过期（默认保留2小时）或 ref 不存在。`
      }

      const allImages = []
      const sliceNotes = []
      okEntries.forEach((entry, idx) => {
        for (const s of entry.slices) allImages.push(s)
        if (okEntries.length > 1) {
          sliceNotes.push(`第 ${idx + 1} 组为图片 ${entry.ref}${entry.slices.length > 1 ? `（纵向长图切分为 ${entry.slices.length} 段）` : ''}`)
        } else if (entry.slices.length > 1) {
          sliceNotes.push(`这是一张纵向长截图，已按从上到下顺序切分为 ${entry.slices.length} 张连续图片，请连贯阅读。`)
        }
      })

      const prefixNote = sliceNotes.length > 0 ? `（注：${sliceNotes.join('；')}）\n` : ''
      const basePrompt = okEntries.length > 1
        ? (question ? `针对这 ${okEntries.length} 张图片，请回答：${question}` : `请依次详细描述这 ${okEntries.length} 张图片的内容和关键细节。`)
        : (question ? `针对这张图片，请回答：${question}` : '请详细描述这张图片的内容和画面细节。')

      const imagePayload = {
        role: 'user',
        content: [
          ...allImages.map(img => ({ type: 'image', image: img.base64, mimeType: img.mimeType })),
          { type: 'text', text: prefixNote + basePrompt }
        ]
      }

      const client = context?.getClient?.()
      const currentFeatures = client?.features || []
      const currentCanVision = Array.isArray(currentFeatures) && currentFeatures.includes('visual')
      const activeModel = context?.getOptions?.()?.model || client?.model || 'gemini-2.5-flash'
      const callOptions = {
        model: activeModel,
        disableHistoryRead: true,
        disableHistorySave: true,
        toolChoice: { type: 'none' }
      }

      const appendNotes = (text) => {
        const extra = []
        if (missingRefs.length > 0) extra.push(`以下图片未找到或已过期：${missingRefs.join(', ')}`)
        if (truncated > 0) extra.push(`单次最多查看 ${MAX_REFS} 张图片，已省略其余 ${truncated} 张`)
        return extra.length > 0 ? `${text}\n\n（${extra.join('；')}）` : text
      }

      if (currentCanVision && typeof client.sendMessage === 'function') {
        const response = await client.sendMessage(imagePayload, callOptions)
        const text = response?.contents?.filter(c => c.type === 'text').map(c => c.text).join('\n')
        return appendNotes(text || '识图已完成，但未返回文字描述。')
      }

      const chaite = context?.getChaite?.() || Chaite.getInstance()
      const channelsManager = chaite?.getChannelsManager?.()
      if (channelsManager) {
        const allChannels = await channelsManager.getAllChannels()
        const visionChannel = allChannels.find(c =>
          c.status === 'enabled' && c.models?.some(m => m.features?.includes('visual'))
        )

        if (visionChannel) {
          const visualModel = visionChannel.models?.find(m => m.features?.includes('visual'))
          if (visualModel) {
            await visionChannel.ready()
            const modelName = visualModel.name
            const subContext = new ChaiteContext(chaite.getLogger?.())
            subContext.setChaite(chaite)

            const subClient = createClient(visionChannel.adapterType, visionChannel.getOptionsForModel(modelName), subContext)
            const response = await subClient.sendMessage(imagePayload, {
              ...callOptions,
              model: modelName
            })
            const text = response?.contents?.filter(c => c.type === 'text').map(c => c.text).join('\n')
            return appendNotes(text || '独立视觉渠道已完成识图，但未返回文字描述。')
          }
        }
      }

      if (client && typeof client.sendMessage === 'function') {
        const response = await client.sendMessage(imagePayload, callOptions)
        const text = response?.contents?.filter(c => c.type === 'text').map(c => c.text).join('\n')
        return appendNotes(text || '识图已完成，但未返回文字描述。')
      }

      return `已找到图片 ${okEntries.map(e => e.ref).join(', ')}，但系统无可用视觉模型处理。`
    } catch (err) {
      const msg = String(err?.message || err || '')
      return `查看图片失败：${msg}\n（提示：若因图片体积或分辨率超出当前模型限制而报错，请根据报错信息传入 max_dimension（如 2048、1600、1280）和/或 quality（如 80、70）重新调用 ask_about_image 压缩后查看。）`
    }
  }
}
