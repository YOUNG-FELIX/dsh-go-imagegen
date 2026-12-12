// imagegen enhance —— 模型筛选、尺寸映射、应答解析与请求构造。
//
// 纯 ESM 模块，由 index.js 引用。
// 供应商结构：{ key, kind, label, endpoint, modelsUrl, model, order, free, sizeSep, ... }

/** 按 /models 元数据优先、名称规则兜底分类；同时服务原生面板与宿主池发现。 */
export function classifyMediaModel(raw) {
  const entry = raw && typeof raw === 'object' ? raw : { id: raw }
  const id = String(entry?.id || '').trim()
  if (!id) return undefined
  const tags = Array.isArray(entry.tags) ? entry.tags.join(' ') : ''
  const modalities = typeof entry.modalities === 'object' ? JSON.stringify(entry.modalities) : String(entry.modalities || '')
  const domain = String(entry.domain || entry.type || '')
  const meta = `${tags} ${modalities} ${domain}`.toLowerCase()
  if (/(text-to-video|image-to-video|t2v|i2v|video-output|"output"[^}]*"video")/iu.test(meta)) return 'video'
  if (/(text-to-image|image-to-image|image-generation|t2i|"output"[^}]*"image")/iu.test(meta)) return 'image'
  if (/(video|minimax.?h3|hailuo|kling|veo|sora|seedance)/iu.test(id)) return 'video'
  if (/(seed3d|hitem3d|hyper3d|hunyuan3d|(?:^|[-_])(?:audio|speech|tts)(?:[-_]|$))/iu.test(id) || /(text-to-speech|audio-output)/iu.test(meta)) return 'other'
  // 无元数据时才用名称推断，并排除文本、语音与理解模型。
  if (/\b(vl|ocr|asr|tts|audio|embedding|rerank|omni|realtime|translate|mt-|live|coder|math|deepseek|kimi|glm|mimo|nemotron|longcat|ling|qwen[0-9]|qwq|qvq)\b/iu.test(id)) return undefined
  if (/(image|imagen|wanx|wan2|z-image|flux|seedream|t2i|draw|cogview|kolors|sd3|sdxl|stable-?diffusion|dall|hunyuan.*image|qwen-image)/iu.test(id)) return 'image'
  return undefined
}

/** 从 /models 的字符串或对象清单中筛选文生图与图编辑模型。 */
export function pickImageModels(entries) {
  const scored = []
  for (const raw of entries || []) {
    if (classifyMediaModel(raw) !== 'image') continue
    scored.push(String(raw?.id || raw).trim())
  }
  const rank = (id) => {
    if (/wan2\.7-image-pro/iu.test(id)) return 0
    if (/wan2\.7-image/iu.test(id)) return 1
    if (/qwen-image-2\.1-turbo/iu.test(id)) return 2
    if (/qwen-image-3\.0-pro/iu.test(id)) return 3
    if (/qwen-image-3\.0/iu.test(id)) return 4
    if (/qwen-image-2\.1-pro/iu.test(id)) return 5
    if (/qwen-image-2\.0-pro/iu.test(id)) return 6
    if (/z-image-turbo/iu.test(id)) return 7
    if (/qwen-image/iu.test(id)) return 8
    if (/pro/iu.test(id)) return 9
    return 10
  }
  scored.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return [...new Set(scored)]
}

/** 把长宽比映射为供应商尺寸字符串。mm 接口用 '*' 分隔，OpenAI 兼容接口用 'x'。
 *  各档均保证总像素不小于 921600，即火山 Seedream 要求的最小面积。 */
export function sizeFor(aspect, sep = '*') {
  const table = {
    '1:1': [1024, 1024],
    '2:3': [1024, 1536],
    '3:4': [1152, 1536],
    '9:16': [864, 1536],
    '16:9': [1536, 864],
  }
  const [w, h] = table[aspect] || table['2:3']
  return `${w}${sep}${h}`
}

/** 从 multimodal-generation 应答中取出第一张图片，返回 { url } 或 { b64 }。 */
export function extractMmImage(payload) {
  try {
    const content = payload?.output?.choices?.[0]?.message?.content
      ?? payload?.output?.choices?.[0]?.content
      ?? payload?.choices?.[0]?.message?.content
    if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === 'string' && /^https?:\/\//iu.test(part)) return { url: part }
        if (part && typeof part === 'object') {
          const u = part.image ?? part.url ?? part.image_url
          if (typeof u === 'string' && /^https?:\/\//iu.test(u)) return { url: u }
          const b = part.b64_json ?? part.image_base64 ?? part.image
          if (typeof b === 'string' && b.length > 64 && !/^https?:/iu.test(b)) return { b64: b }
        }
      }
    }
    // 异步任务结果：output.results[].url 或 output.results[].b64_json
    const results = payload?.output?.results
    if (Array.isArray(results)) {
      for (const r of results) {
        if (typeof r?.url === 'string') return { url: r.url }
        if (typeof r?.b64_json === 'string') return { b64: r.b64_json }
      }
    }
  } catch { /* 解析失败时返回 undefined */ }
  return undefined
}

/** 判断供应商与模型是否支持图生图（image 入参）。 */
export function supportsImage(vendor, model) {
  const text = `${vendor?.key ?? ''} ${vendor?.baseUrl ?? ''} ${model ?? ''} ${vendor?.model ?? ''}`
  // WorkBuddy 已接 /v2/images/edits：generateOne 带 image 入参时改走 edits 端点，
  // 与 generations 同一套 vault 凭据，改图不再需要桥接插件的 draw 工具。
  if (vendor?.kind === 'workbuddy') return true
  if (vendor?.supportsImage === true) return true
  if (vendor?.supportsImage === false) return false
  // 支持 image 入参的情况：Seedream 4.0 及以后、各家的 *-edit 模型；
  // agnes 的 /v1/images/generations 同样接受 image（data URI 或 URL）。
  return /seedream-4|seedream-5|seedream_4|seed_edit|seededit|gpt-image-.*edit|-edit\b|agnes/i.test(text)
}

/** 构造给定供应商的一次生图请求；返回 fetch init，实际发送由调用方负责。 */
export function buildRequest(vendor, { prompt, aspect, model, image, seed, size } = {}) {
  const clean = String(prompt || '').trim()
  // seed 仅尽力而为：供应商接受时才带上，不保证逐位复现。
  const seedVal = Number.isInteger(seed) ? seed : undefined
  if (vendor.kind === 'mm') {
    const parameters = { size: size || sizeFor(aspect, vendor.sizeSep || '*'), watermark: false, n: 1 }
    if (seedVal !== undefined) parameters.seed = seedVal
    return {
      endpoint: vendor.endpoint,
      headers: { 'content-type': 'application/json' },
      body: {
        model: model || vendor.model,
        input: { messages: [{ role: 'user', content: [{ text: clean }] }] },
        parameters,
      },
    }
  }
  if (vendor.kind === 'pollinations') {
    const [pw, ph] = (size || sizeFor(aspect, 'x')).split('x')
    const q = new URLSearchParams({ width: pw, height: ph, model: model || vendor.model || 'flux' })
    if (seedVal !== undefined) q.set('seed', String(seedVal))
    return { endpoint: `https://image.pollinations.ai/prompt/${encodeURIComponent(clean)}?${q}`, headers: {}, raw: true }
  }
  // OpenAI 兼容接口。
  // watermark 不是通用参数：agnes 的 text image queue 收到会返回
  // 400 "watermark is not supported by text image queue"。
  // 仅向明确支持的通道（火山 / 豆包 Seedream）发送。
  const wantsWatermark = vendor.sendWatermark === true
    || (vendor.sendWatermark !== false && /ark|doubao|seedream/i.test(`${vendor.key ?? ''} ${vendor.baseUrl ?? ''} ${vendor.model ?? ''}`))
  const body = {
    model: model || vendor.model,
    prompt: clean,
    size: size || sizeFor(aspect, vendor.sizeSep || 'x'),
    n: 1,
    response_format: 'b64_json',
  }
  if (wantsWatermark) body.watermark = false
  if (seedVal !== undefined) body.seed = seedVal
  // 图生图：把参考图放入 image 字段（URL 或 data URI）。
  if (typeof image === 'string' && image !== '') body.image = image
  return {
    endpoint: vendor.endpoint,
    headers: { 'content-type': 'application/json' },
    body,
  }
}
