import { appendFileSync, readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import * as vmgr from './vendors.mjs'

// 画师胶囊：原生面板列出可用生图模型，带画质与状态标签。
// 选中一条后把「用 <模型> 画…」插入输入框而不自动发送，由 agent 按指令调用 generate_image。
// 数据源为 imagegen 供应商列表；面板打开时不发起网络请求。

// 画师能力已并入 imagegen（原生侧）：模型列表面板 + 实时可用性探测。
export const pickerName = 'imagegen-picker'

// { label: 显示名, cap: 画质或能力说明, tier: 分组顺序, status?: 固定状态 }
// 供应商显示名，用于分组标题。
const GROUP_LABEL = {
  tokenhub: 'TokenHub',
  agnes: 'Agnes AI',
  'ark-image': '火山方舟',
  pollinations: 'Pollinations',
  workbuddy: 'WorkBuddy',
  trae: 'Trae（账号积分）',
  audio: '语音合成',
  video: '视频生成',
}
const GROUP_ORDER = ['agnes', 'tokenhub', 'ark-image', 'workbuddy', 'trae', 'pollinations', 'video', 'audio']

/**
 * 模型元数据：为已知模型提供显示名、画质说明与分组顺序。
 *
 * 该表只用于展示，不决定模型清单。清单来自启用供应商的 /models 发现结果
 * 与配置中声明的模型，表中未收录的模型同样显示，并以 id 作为名称。
 */
const MODEL_META = {
  // 通用画质档
  'gpt-image-2': { label: 'gpt-image-2', cap: '慢', tier: 10 },
  'gpt-image-2-edit': { label: 'gpt-image-2 改图', cap: '改图', tier: 10 },
  'gpt-image-2.5-flare': { label: 'gpt-image-2.5 Flare', cap: '快', tier: 11 },
  'gpt-image-2.6-flare': { label: 'gpt-image-2.6 Flare', cap: '最新', tier: 11 },
  // Agnes
  'agnes-image-2.5-flash': { label: 'Agnes 2.5', cap: '细节', tier: 20 },
  'agnes-image-2.1-flash': { label: 'Agnes 2.1', cap: '均衡', tier: 21 },
  'agnes-image-2.0-flash': { label: 'Agnes 2.0', cap: '默认', tier: 22 },
  // 火山 Seedream
  'doubao-seedream-5-5-261028': { label: 'Seedream 5.5', cap: '最新', tier: 30 },
  'doubao-seedream-5-0-pro-260628': { label: 'Seedream 5.0 Pro', cap: '精细', tier: 31 },
  'doubao-seedream-5-0-flash-260915': { label: 'Seedream 5.0 Flash', cap: '快', tier: 32 },
  'doubao-seedream-5-0-260128': { label: 'Seedream 5.0 Lite', cap: '组图', tier: 33 },
  'doubao-seedream-4-5-251128': { label: 'Seedream 4.5', cap: '经典', tier: 34 },
  'doubao-seedream-4-0-250828': { label: 'Seedream 4.0', cap: '旧版', tier: 35 },
  'doubao-seedream-4-0-20260415': { label: 'Seedream 4.0 (260415)', cap: '旧版', tier: 36 },
  // Trae（账号积分，Seedream 5）：模型 id 是上游固定值，不随 /models 变化
  seedream_5: { label: 'Trae · Seedream 5', cap: '积分 · 账号', tier: 40 },
  // 免费兜底（status 固定，不受供应商探测影响）
  flux: { label: 'Flux', cap: '免费', tier: 90, status: 'free' },
  turbo: { label: 'Turbo', cap: '免费', tier: 91, status: 'free' },
}

/** 进入画师面板的模型范围：仅生图模型，文本、向量与翻译模型排除。 */
const MEDIA_DOMAIN_RE = /^(imagegeneration|videogeneration|3dgeneration)$/iu
const TEXT_DOMAIN_RE = /^(llm|vlm|embedding|rerank|tts|asr|textgeneration)$/iu
const MEDIA_ID_RE = /(image|imagen|seedream|seedance|seed3d|hitem3d|hyper3d|flux|dall-?e|kolors|cogview|qwen-image|z-image|wanx?\d|t2i|hunyuan[\w-]*image|sd3)/iu

/**
 * 判断模型是否属于画师面板的管辖范围。
 *
 * 优先使用 /models 返回的 domain 字段，其取值比 id 正则更可靠；
 * domain 缺失时按 id 推断（hitem3d、hyper3d 等模型没有 domain）。
 */
function isMediaModel(id, domain) {
  if (typeof domain === 'string' && domain !== '') {
    if (MEDIA_DOMAIN_RE.test(domain)) return true
    if (TEXT_DOMAIN_RE.test(domain)) return false
  }
  return MEDIA_ID_RE.test(String(id))
}

/**
 * 判断模型是否为生图模型，画师面板只列出这一类。
 *
 * 火山 /models 同时返回 VideoGeneration 与 3DGeneration 模型，
 * 而 pick: 动作插入的指令调用的是 generate_image，选择视频或 3D 模型只会报错，
 * 因此面板只列图片模型，视频与 3D 模型的数量以一行说明单独给出。
 */
const VIDEO_ID_RE = /seedance|video|t2v|i2v/iu
const THREE_D_ID_RE = /seed3d|hitem3d|hyper3d/iu
const VIDEO_NAME_RE = /(minimax.?h3|hailuo|kling|veo\b|sora|t2v|i2v|video)/iu

function isImageModel(id, domain) {
  const text = String(id ?? '')
  if (THREE_D_ID_RE.test(text) || VIDEO_ID_RE.test(text)) return false
  if (typeof domain === 'string' && domain !== '') {
    if (/^imagegeneration$/iu.test(domain)) return true
    if (/^(videogeneration|3dgeneration)$/iu.test(domain)) return false
  }
  return /image|imagen|seedream|flux|dall-?e|kolors|cogview|qwen-image|z-image|wanx?\d|t2i|hunyuan[\w-]*image|sd3/iu.test(text)
}

/** 分组顺序：已知模型按 tier，未知模型按模式归类，默认值 70。 */
function tierOf(id) {
  const meta = MODEL_META[id]
  if (meta && typeof meta.tier === 'number') return meta.tier
  if (/seedream/i.test(id)) return 30
  if (/seedance/i.test(id)) return 40
  if (/seed3d|hitem3d|hyper3d/i.test(id)) return 50
  if (/agnes/i.test(id)) return 20
  if (/gpt-image/i.test(id)) return 10
  return 70
}

/** 不从 /models 发现的虚拟条目，包括工具类与免费直连通道。 */
const AUDIO_ROWS = [
  { id: 'audio:zh-CN-XiaoxiaoNeural', label: '晓晓 · 温柔女声', voice: 'zh-CN-XiaoxiaoNeural' },
  { id: 'audio:zh-CN-XiaoyiNeural', label: '晓伊 · 活泼女声', voice: 'zh-CN-XiaoyiNeural' },
  { id: 'audio:zh-CN-YunxiNeural', label: '云希 · 阳光男声', voice: 'zh-CN-YunxiNeural' },
  { id: 'audio:zh-CN-YunjianNeural', label: '云健 · 沉稳男声', voice: 'zh-CN-YunjianNeural' },
  { id: 'audio:zh-CN-YunyangNeural', label: '云扬 · 播音男声', voice: 'zh-CN-YunyangNeural' },
  { id: 'audio:zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北女声', voice: 'zh-CN-liaoning-XiaobeiNeural' },
]

// Trae 已按真供应商接入（kind 'trae'，模型 seedream_5）：面板里点它就是
// generate_image + provider=trae，不再插一条「直接用 trae_draw_image」绕开画师。
// WorkBuddy 同理：生图与改图都已并入 generate_image（改图走 /v2/images/edits），
// 这行保留为 WorkBuddy 的生图/改图统一入口，插入指令走 generate_image +
// provider=workbuddy，不再指去桥接插件的 workbuddy_draw_image。
const VIRTUAL_ROWS = [
  { id: 'workbuddy_draw_image', label: 'WorkBuddy 混元生图', cap: '积分 · 含改图', status: 'tool' },
]

// 各状态对应的文案。实际状态由 probe 探测得出，此处只定义展示形式。
// 错误码含义参考火山方舟 error-codes 文档：
//   SetLimitExceeded       体验模式用量上限
//   QuotaExceeded          免费额度耗尽
//   ModelNotOpen / NotFound 未开通
const STATUS = {
  probe: { badge: '· 待验证', tone: 'muted' },
  ok: { badge: '✓ 已验证', tone: 'good' },
  free: { badge: '✓ 免费', tone: 'good' },
  tool: { badge: '✓ 工具', tone: 'good' },
  limited: { badge: '⚠ 额度上限', tone: 'warn' },
  noquota: { badge: '⚠ 额度耗尽', tone: 'warn' },
  unopened: { badge: '🔒 未开通', tone: 'warn' },
  nokey: { badge: '✗ 无 key', tone: 'bad' },
  error: { badge: '✗ 失败', tone: 'bad' },
}
/**
 * 模型归属的唯一来源是数据，其次是供应商配置声明，不按模型名推断：
 *   ① 探测结果 discovered —— 模型在哪家供应商的 /models 上被发现，即归属该家；
 *   ② 供应商配置的 models / model —— 声明了清单的供应商认领自己的模型；
 *   ③ 虚拟工具条目（workbuddy_draw_image）按前缀归属。
 *
 * 所有归属查询统一走下面这一个 id → vendor 索引。
 */
function buildProviderIndex() {
  const index = new Map()
  for (const r of AUDIO_ROWS) index.set(r.id, 'audio')
  // ① 探测结果优先：按供应商唯一 URL 的 /models 分组存下，天然 URL 归属。
  try {
    const discovered = cacheNow().discovered ?? {}
    for (const [prov, list] of Object.entries(discovered)) {
      if (!Array.isArray(list)) continue
      for (const id of list) if (typeof id === 'string') index.set(id, prov)
    }
  } catch { /* 探测缓存还没初始化 */ }
  // ② 供应商配置声明的 models / model（只填空，不覆盖探测结果）。
  try {
    const list = Array.isArray(vendorCache?.vendors) ? vendorCache.vendors : []
    for (const v of list) {
      const declared = Array.isArray(v?.models) && v.models.length
        ? v.models : (v?.model ? [v.model] : [])
      for (const id of declared) {
        if (typeof id === 'string' && !index.has(id)) index.set(id, v.key)
      }
    }
  } catch { /* vendorCache 还没初始化 */ }
  // ③ 虚拟工具条目。
  index.set('workbuddy_draw_image', 'workbuddy')
  return index
}


// 实时状态探测
//
// 面板打开时并发探测各模型的可用性，结果缓存 60 秒。
// 额度变化后，下一次打开面板即可反映。

const PROBE_TTL_MS = 60_000
// 探测结果持久化到磁盘，使引擎重启后无需重新探测。
// 缺少该文件时，重启后状态会退回待探测。
const PROBE_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-go', 'dsh-imagegen-picker.probe.json')
// 旧版本使用的缓存路径，读取时作为回落，避免升级后丢失已有的探测结果。
const PROBE_FILE_LEGACY = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-go', 'local-image-picker.probe.json')

function loadProbeCache() {
  // 依次尝试当前缓存路径与旧版本路径。
  for (const file of [PROBE_FILE, PROBE_FILE_LEGACY]) {
    try {
      if (!existsSync(file)) continue
      const j = JSON.parse(readFileSync(file, 'utf8'))
      if (!j || typeof j.map !== 'object') continue
      // discovered 与 discoveredOther 需一并读回，二者记录 /models 探测到的
      // 模型 id → 供应商归属。只读 map 会在引擎重启后丢失归属，
      // 导致兜底逻辑将 gpt-image-* 变体全部归入 agnes 组。
      return {
        at: Number(j.at) || 0,
        map: j.map,
        discovered: j.discovered && typeof j.discovered === 'object' ? j.discovered : {},
        discoveredOther: j.discoveredOther && typeof j.discoveredOther === 'object' ? j.discoveredOther : {},
      }
    } catch { /* 试下一个路径 */ }
  }
  return { at: 0, map: {} }
}
function saveProbeCache(cache) {
  try {
    const dir = dirname(PROBE_FILE)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(PROBE_FILE, JSON.stringify(cache), { mode: 384 })
  } catch {}
}

// 首次打开面板时才读盘，插件加载阶段不执行 IO。
let probeCache = null
function cacheNow() {
  if (probeCache === null) probeCache = loadProbeCache()
  return probeCache
}


/** 从 DSH 凭据文件读取 key，与运行时（index.js）同源：
 *  候选路径与 refs 解析统一走 vendors.mjs 的共享实现，两边口径一致；
 *  面板另按文件 mtime 做 30 秒缓存，避免每次刷新都读盘解析。 */
let credsCache = { at: 0, mtimeMs: -1, file: '', map: {} }
function credsOf() {
  try {
    for (const file of vmgr.credentialFileCandidates()) {
      if (!existsSync(file)) continue
      const stamp = statSync(file).mtimeMs
      if (credsCache.file === file && credsCache.mtimeMs === stamp && Date.now() - credsCache.at < 30_000) return credsCache.map
      const parsed = vmgr.parseCredentialRefs(readFileSync(file, 'utf8'))
      if (Object.keys(parsed).length === 0) continue
      credsCache = { at: Date.now(), mtimeMs: stamp, file, map: parsed }
      return parsed
    }
  } catch {}
  return {}
}

/**
 * 供应商的只读 /models 鉴权端点，完全取自供应商配置。
 *
 * 探测不得触发生图请求：生图与 3D 生成均按次计费，
 * 反复探测会消耗账户额度。
 *
 * /models 只做 key 鉴权，不产生推理开销：
 *   200        key 有效且网关可达
 *   401 / 403  key 无效或无权限
 *   404        网关不支持 /models，状态记为未知
 */
function endpointOfVendor(v) {
  try {
    const base = String(v.baseUrl || '').replace(/\/+$/u, '')
    let url = String(v.modelsUrl || '')
    if (url && !/^https?:/iu.test(url)) url = base + (url.startsWith('/') ? url : '/' + url)
    if (!url) url = vmgr.modelsUrlFromEndpoint(v.endpoint, v.baseUrl) || ''
    if (!/^https?:/iu.test(url)) return null
    // key 名全集与运行时 resolveKey 共用 vendors.mjs 的 keyNamesForVendor，
    // 面板判「有无 key」与运行时实际取 key 用同一套名字。
    return { url, keys: vmgr.keyNamesForVendor(v) }
  } catch { return null }
}

/** 当前启用的供应商。原生面板的启停与网页端 disabledVendors 均生效。 */
function enabledVendorsNow() {
  let vendors = []
  try { vendors = vendorsNow() } catch { vendors = [] }
  const hardDisabled = new Set(
    Array.isArray(settingsSnapshot?.values?.disabledVendors) ? settingsSnapshot.values.disabledVendors : [],
  )
  return vendors.filter((v) => v?.enabled !== false && !hardDisabled.has(v.key))
}

/** 将鉴权结果映射为状态。 */
function statusOfAuth(http, hasKey) {
  if (!hasKey) return 'nokey'
  if (http === 200) return 'ok'            // /models 返回成功，完成只读验证
  if (http === 401 || http === 403) return 'nokey'   // key 无效或无权限
  // 端点形态不支持或不接受 /models 时没有完成验证，不乐观记为 ok。
  if (http === 404 || http === 400 || http === 405 || http === 422) return 'probe'
  // 429 与 5xx 属网关临时问题，不记为失败：
  // 返回 undefined 由调用方保留上一次状态。
  return undefined
}

/**
 * 供应商在配置中声明的模型，用于离线兜底与状态落点。
 * 以 models 数组为准，未填写时退回单个 model。
 * 该清单仅代表供应商的声明，不参与归属判定，归属以 /models 探测结果为准。
 */
function declaredModelsOf(v) {
  return Array.isArray(v?.models) && v.models.length ? v.models : (v?.model ? [v.model] : [])
}

/**
 * 探测所有模型，仅请求 /models 鉴权接口，不产生积分消耗。
 *
 * 归属来自数据：逐供应商请求各自的 modelsUrl，模型在哪家被发现即归属哪家，
 * 结果写入 discovered[vendor.key]。面板的模型列表、分组与探测状态均以此为准。
 *
 * 超时与异常不降级为失败：仅明确的 401 / 403 记为无 key，
 * 5xx 与超时保留上一次已知状态，使刷新只在获得新数据时更新。
 */
async function probeAll(rows = [], budgetMs = 15_000) {
  const creds = credsOf()
  const prevCache = cacheNow()
  const prev = prevCache.map ?? {}
  // 沿用上一次的发现结果：某家这次超时了，不能把已知道的清单丢掉。
  const discovered = { ...(prevCache.discovered ?? {}) }
  const discoveredOther = { ...(prevCache.discoveredOther ?? {}) }
  // 视频模型（tag text-to-video / image-to-video）：与生图分开展示。
  const videos = Array.isArray(prevCache.videos) ? prevCache.videos.slice() : []
  const map = {}
  const unresolved = new Set()

  // 1) 免费 / 工具条目：无需 key、无额度概念，直接标可用。
  for (const r of rows) {
    if (r.status === 'free') map[r.id] = 'free'
    if (r.status === 'tool') map[r.id] = 'tool'
  }

  // 逐供应商探测，每家只请求一次自己的 /models，归属即 vendor.key。
  const vendors = enabledVendorsNow().filter((v) => endpointOfVendor(v) !== null)
  await Promise.allSettled(vendors.map(async (v) => {
    const prov = v.key
    const ep = endpointOfVendor(v)
    const key = ep.keys.map((n) => creds[n]).find((x) => x && x.trim())
    const declared = declaredModelsOf(v)
    if (!key) {
      for (const id of declared) if (map[id] === undefined) map[id] = 'nokey'
      return
    }
    let st
    try {
      const res = await fetch(ep.url, {
        // nachoneko 与 opencode 经 Cloudflare，缺少 UA 会返回 403（错误码 1010）。
        headers: {
          Authorization: 'Bearer ' + key,
          accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        },
        signal: AbortSignal.timeout(budgetMs),
      })
      st = statusOfAuth(res.status, true)
      if (st === 'ok') {
        try {
          const j = await res.json()
          const entries = Array.isArray(j?.data) ? j.data : []
          const media = []
          let others = 0
          for (const m of entries) {
            const mid = m?.id
            if (typeof mid !== 'string' || mid === '') continue
            // 视频模型先判：MiniMax-H3 这类名字不含 image，过不了 isMediaModel。
            if (VIDEO_NAME_RE.test(mid)) {
              if (!videos.some((x) => x.id === mid && x.vendor === prov)) videos.push({ id: mid, name: mid, vendor: prov })
              continue
            }
            if (!isMediaModel(mid, m?.domain)) continue
            if (isImageModel(mid, m?.domain)) media.push(mid)
            else others += 1
          }
          // 用户手动勾选并写入配置的模型：只要出现在该家清单中即收录为生图模型，
          // 不受自动识别规则限制。
          const entryIds = new Set(entries.map((m) => m?.id).filter((x) => typeof x === 'string'))
          for (const id of declared) {
            if (entryIds.has(id) && !media.includes(id)) { media.push(id); if (others > 0) others -= 1 }
          }
          // 归属：这些模型就在这家 URL 的 /models 上被发现 → 归 prov。
          if (media.length > 0) discovered[prov] = media
          else delete discovered[prov]
          if (others > 0) discoveredOther[prov] = others
          else delete discoveredOther[prov]
          // 清单里的生图模型 = 可用。
          for (const mid of media) if (map[mid] === undefined) map[mid] = 'ok'
          // 配置声称有、但这次清单里没有的 → 未开通。
          for (const id of declared) {
            if (!media.includes(id) && map[id] === undefined) map[id] = 'unopened'
          }
        } catch { /* 404 / 非 JSON：保留旧清单，声明模型下面的兜底会给状态 */ }
      }
    } catch {
      st = undefined  // 超时 / 断网：这次没结论，回落旧状态。
    }
    if (st !== undefined) {
      // 有明确鉴权结论（ok / nokey 等）：给这家声明的模型落状态。
      for (const id of declared) if (map[id] === undefined) map[id] = st
    } else {
      // 超时或异常不写 ok；沿用上一次明确的非 ok 结论，否则保持待验证。
      for (const id of declared) {
        if (map[id] !== undefined) continue
        if (typeof prev[id] === 'string' && prev[id] !== 'error' && prev[id] !== 'ok') map[id] = prev[id]
        else unresolved.add(id)
      }
    }
  }))

  // WorkBuddy：模型不在各家 /models 里，改读官方 /v3/config（token 取插件 vault）。
  // 这样面板能「正确列出」并随官方目录自动更新，而不是依赖桥接插件的旧清单。
  if (enabledVendorsNow().some((v) => v?.key === 'workbuddy')) {
    try {
      const found = await vmgr.fetchWorkbuddyImageModels(AbortSignal.timeout(budgetMs))
      if (found.ok && Array.isArray(found.models) && found.models.length) {
        // 直连 /v2/images/generations 只列 text-to-image；视频与纯编辑模型各有专用区。
        const t2i = found.models.filter((m) => Array.isArray(m.tags) && m.tags.includes('text-to-image'))
        const ids = [...new Set(t2i.map((m) => m.id))]
        if (ids.length) {
          discovered.workbuddy = ids
          for (const id of ids) map[id] = 'ok'
        }
        // 声明但未出现在官方目录里的旧模型保持待验证，不把“已登录”当成“模型可用”。
        // 同一次 /v3/config 也带回视频模型，存给面板单独分组。
        const vids = found.models
          .filter((m) => Array.isArray(m.tags) && m.tags.some((t) => t === 'text-to-video' || t === 'image-to-video'))
          .map((m) => ({ id: m.id, name: m.name || m.id, vendor: 'workbuddy' }))
        for (const video of vids) {
          if (!videos.some((x) => x.id === video.id && x.vendor === video.vendor)) videos.push(video)
        }
      }
    } catch { /* 保留上一次清单 */ }
  }

  // Trae：模型是上游固定的 seedream_5，没有 /models 可读，改用
  // /get_resource_url 验凭据（换签名地址不产生积分，是这条链上最便宜的鉴权探针）。
  const traeVendor = enabledVendorsNow().find((v) => v?.key === 'trae')
  if (traeVendor !== undefined) {
    const declared = declaredModelsOf(traeVendor)
    const cred = vmgr.traeCredential()
    if (cred === undefined) {
      for (const id of declared) map[id] = 'nokey'
    } else {
      try {
        const r = await fetch(`${vmgr.traeImageBase(cred.region)}/api/ide/v1/get_resource_url`, {
          method: 'POST',
          headers: vmgr.traeHeadersOf(cred),
          body: JSON.stringify({ uri_list: ['__imagegen_probe__'] }),
          signal: AbortSignal.timeout(budgetMs),
        })
        const st = r.ok ? 'ok' : (r.status === 401 || r.status === 403 ? 'nokey' : 'probe')
        for (const id of declared) map[id] = st
        if (r.ok) discovered.trae = [...new Set([...(discovered.trae ?? []), ...declared])]
      } catch { /* 超时保留上一次状态 */ }
    }
  }

  for (const id of unresolved) map[id] = 'probe'

  probeCache = { at: Date.now(), map, discovered, discoveredOther, videos }
  saveProbeCache(probeCache)
  return map
}


/**
 * 原生设置页
 *
 * 把 imagegen 的配置项搬到原生面板，无需切换网页端即可修改：
 * 默认供应商、画幅、张数、免费兜底、自动发现、画质增强、超时与输出目录。
 *
 * 读写通过宿主 settings service（ctx.inject(['settings'])）：
 *   describe()                读取当前值与 revision
 *   mutate(ns, ops, revision) 按路径写回 profile 配置
 * 写入目标与网页端设置页为同一份 cordis.patch.yml。
 */
let settingsServiceRef = null
function currentSettings() { return settingsServiceRef }

const SETTINGS_NS = 'imagegen'

/** 配置项到原生面板控件的映射。key 需与 Config schema 的字段名一致。 */
const SETTING_FIELDS = [
  { key: 'defaultProvider', label: '默认供应商', type: 'select',
    options: [['auto', '自动选择'], ['agnes', 'Agnes'], ['tokenhub', 'TokenHub'], ['ark-image', '火山方舟'], ['workbuddy', 'WorkBuddy 混元'], ['trae', 'Trae Seedream 5'], ['pollinations', 'Pollinations']] },
  { key: 'aspect', label: '画幅', type: 'select',
    options: [['1:1', '1:1 方'], ['2:3', '2:3 竖'], ['3:4', '3:4'], ['9:16', '9:16'], ['16:9', '16:9 横']] },
  { key: 'count', label: '每次张数', type: 'select',
    options: [['1', '1 张'], ['2', '2 张'], ['3', '3 张'], ['4', '4 张']] },
  { key: 'pollinationsEnabled', label: '免费兜底', type: 'toggle' },
  { key: 'autoDiscover', label: '自动发现模型', type: 'toggle' },
  { key: 'quality', label: '清晰度', type: 'select',
    options: [['standard', '标准 ~1MP'], ['high', '高清 ~2.3MP'], ['ultra', '超清 ~4.2MP'], ['max', '最大 ~8.4MP']] },
  { key: 'qualityPrompt', label: '自动加画质描述', type: 'toggle' },
  { key: 'attachMode', label: '输出方式', type: 'select',
    options: [
      ['inline', '内嵌附件（删文件图仍在）'],
      ['link', '仅链接（删文件即裂图）'],
      ['file', '不显示 · 只落盘（无图无链接）'],
    ],
    hint: '内嵌=图随消息走；仅链接=只发 /imagegen 链接；只落盘=只存文件、聊天里不出现' },
  { key: 'requestTimeoutMs', label: '超时(毫秒)', type: 'number' },
  { key: 'outDir', label: '输出基目录', type: 'text', hint: '留空默认 /sdcard/Download/DSH-Go；图片/视频/音频自动进 generate_image / generate_video / generate_audio 子目录' },
  { key: 'imageDir', label: '图片目录(可选覆盖)', type: 'text' },
  { key: 'videoDir', label: '视频目录(可选覆盖)', type: 'text' },
  { key: 'audioDir', label: '音频目录(可选覆盖)', type: 'text' },
  // 供应商级配置（apiKeys / baseUrls / models / priority / disabledVendors）
  // 不在本页出现：它们曾在此注册了 stage/set 绑定与字典动作，却从未被
  // settingsView 渲染，是点不到的死接线，已删除。字段在 Config schema 里
  // 保留，网页设置页与 schema 表单仍可修改；供应商的排序/启停在本面板的
  // 「供应商」区直接管理。
]

/** 读当前 imagegen 配置。 */
async function readImagegenSettings(settings) {
  try {
    const descs = await settings.describe({ redactSecrets: false })
    const d = (Array.isArray(descs) ? descs : []).find((x) => x?.ns === SETTINGS_NS)
    if (!d) return { ok: false, values: {}, revision: 0, error: '找不到 imagegen 配置' }
    return { ok: true, values: d.value ?? {}, revision: d.revision ?? 0, error: '' }
  } catch (error) {
    return { ok: false, values: {}, revision: 0, error: error?.message ?? String(error) }
  }
}

/** 写一项配置。 */
async function writeImagegenSetting(settings, key, value, revision) {
  try {
    await settings.mutate(SETTINGS_NS, [{ op: 'set', path: [key], value }], revision)
    return { ok: true, error: '' }
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) }
  }
}

// ---------------------------------------------------------------------------
// 设置值快照
// view() 是同步的、每次打开面板只跑一次；settings.describe() 是异步的。
// 所以先把配置异步读成一份快照，view() 拿快照渲染，改完再刷新快照。
let settingsSnapshot = { values: {}, revision: 0, error: '', at: 0 }
let snapshotInFlight = null

async function refreshSnapshot() {
  const svc = currentSettings()
  if (svc === null) {
    settingsSnapshot = { values: {}, revision: 0, error: '当前环境没有 settings 服务', at: Date.now() }
    return settingsSnapshot
  }
  if (snapshotInFlight !== null) return snapshotInFlight
  snapshotInFlight = (async () => {
    const st = await readImagegenSettings(svc)
    settingsSnapshot = { values: st.values ?? {}, revision: st.revision ?? 0, error: st.error ?? '', at: Date.now() }
    return settingsSnapshot
  })()
  try { return await snapshotInFlight } finally { snapshotInFlight = null }
}

// ---------------------------------------------------------------------------
// 供应商有序列表（imagegen-vendors.json）
// 和网页端设置页同一份文件、同一个模块，改完立刻生效（运行时热读）。
// 原生面板只做「折叠 + 排序 + 启停 + 增删」，字段级编辑仍走网页版，避免手机上填一堆 URL。
let vendorCache = { vendors: [], at: 0 }
async function refreshVendors() {
  try {
    vendorCache = { vendors: await vmgr.loadVendors(), at: Date.now() }
  } catch {
    vendorCache = { vendors: vmgr.defaultVendors(), at: Date.now() }
  }
  return vendorCache.vendors
}
function vendorsNow() {
  // 缓存为空时同步读一次盘：refreshVendors() 是异步的，
  // 其返回前若有停用、排序或编辑操作，会拿到空列表。
  if (!Array.isArray(vendorCache.vendors) || vendorCache.vendors.length === 0) {
    try { vendorCache = { vendors: vmgr.loadVendorsSync(), at: Date.now() } } catch { /* 保持空 */ }
  }
  const list = Array.isArray(vendorCache.vendors) ? vendorCache.vendors.slice() : []
  return list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}
async function persistVendors(change) {
  const ordered = await vmgr.mutateVendors(async () => {
    // 以「合并后的列表」（含宿主池与 WorkBuddy 运行时条目）为基准，
    // 否则对运行时条目的启停/排序会因为文件里没有它而报「找不到」。
    const current = await vmgr.loadVendors()
    const list = typeof change === 'function' ? await change(current) : change
    if (!Array.isArray(list)) throw new TypeError('供应商修改必须返回数组')
    return list.map((v, i) => ({ ...v, order: i }))
  })
  vendorCache = { vendors: ordered, at: Date.now() }
  return ordered
}

// 供应商 key 名表已统一到 vendors.mjs（PROVIDER_KEY_ENV / keyNamesForVendor），
// 运行时与面板共用一份，本文件不再自带第二套表。
const PROVIDER_LABEL = {
  agnes: 'Agnes AI', tokenhub: 'TokenHub', 'ark-image': '火山方舟', pollinations: 'Pollinations',
  workbuddy: 'WorkBuddy', trae: 'Trae', qwen: '通义千问', 'qwen-mm': '千问多模态', doubao: '豆包',
}

function snapshotValue(key, type) {
  if (key === 'attachMode') return attachModeOf(settingsSnapshot.values)
  const v = settingsSnapshot.values?.[key]
  if (type === 'toggle') return v === true
  if (type === 'number') return typeof v === 'number' ? v : 0
  if (type === 'list') return Array.isArray(v) ? v.join(', ') : ''
  return v === undefined || v === null ? '' : String(v)
}
/** 输出方式：inlineAttach 关闭时为仅链接。 */
function attachModeOf(values) {
  const v = values ?? settingsSnapshot.values ?? {}
  if (v.attachToConversation === false) return 'file'
  return v.inlineAttach === false ? 'link' : 'inline'
}

/**
 * 插入输入框的指令中描述输出方式的部分。
 * 需与设置中的输出方式保持一致，否则指令与实际行为不一致。
 * （WorkBuddy 已并入 generate_image，同样受输出方式约束，不再单独措辞。）
 */
function outputPhrase() {
  const mode = attachModeOf()
  if (mode === 'file') return '只落盘、不在对话里附图（输出方式：只落盘）'
  // link 模式需固定为 markdown 图片语法 ![说明](/imagegen/<文件名>)，
  // 仅写「以链接返回」会输出裸 URL，无法渲染。
  if (mode === 'link') return '图用 markdown 图片语法 ![说明](/imagegen/<文件名>) 渲染在对话里、不要生成附件卡片（输出方式：仅链接）'
  return '图直接内联到对话，可生成附件卡片（输出方式：内嵌附件）'
}

/** 从 onChange 事件中取出新值，兼容不同 App 版本的包裹方式。 */
function eventText(event) {
  const v = event?.value
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v !== null && typeof v === 'object') {
    const inner = v.value ?? v.text ?? v.input ?? v.newValue ?? v.fieldValue
    if (typeof inner === 'string' || typeof inner === 'number' || typeof inner === 'boolean') return String(inner)
    if (inner !== null && typeof inner === 'object' && inner.value !== undefined) return String(inner.value)
  }
  return ''
}

/** 设置面板的暂存区：改动先记录在内存中，点击「保存改动」后写盘。
 *  避免每次 onChange 都触发写盘、快照刷新与面板重建。 */
const pendingEdits = new Map()
function stageHintText() {
  // 模块级无 t()（为 settingsView 内的局部函数），此处使用固定中文文案。
  const n = pendingEdits.size
  return n === 0 ? '改动先攒着，点「保存改动」才写入配置' : `有 ${n} 项改动待保存`
}

/** 设置面板的 data 快照（bind 路径 = data.set_xxx）。
 *  只含 settingsView 实际渲染的字段；供应商字典类配置（baseUrls / apiKeys /
 *  models）的 set_* 绑定从未被任何视图消费，已随死接线一并删除。 */
function settingsData() {
  const out = {}
  for (const f of SETTING_FIELDS) {
    out[`set_${f.key}`] = snapshotValue(f.key, f.type)
  }
  out.stageHint = stageHintText()
  return out
}

/** 一个可编辑输入项：label 用中文名，value 取快照，onChange 指向固定 action。 */
function fieldNode(f) {
  const bind = `data.set_${f.key}`
  const value = snapshotValue(f.key, f.type)
  // 只暂存，不写盘：写盘统一由「保存改动」按钮触发。
  const onChange = `stage:${f.key}`
  if (f.type === 'toggle') return { type: 'toggle', label: f.label, bind, value: value === true, onChange }
  if (f.type === 'select') {
    return { type: 'select', label: f.label, bind, value, onChange,
      options: f.options.map(([v, l]) => ({ label: l, value: v })) }
  }
  if (f.type === 'number') return { type: 'number', label: f.label, bind, value, onChange, placeholder: f.hint ?? '' }
  return { type: 'textField', label: f.label, bind, value, onChange, placeholder: f.hint ?? '' }
}

/** 设置页视图：静态渲染快照 + 折叠分区（基本 / 供应商 / 高级）。 */
function settingsView(caps) {
  const zh = caps?.locale !== 'en'
  const t = (a, b) => (zh ? a : b)
  const st = settingsSnapshot
  const byKey = (k) => SETTING_FIELDS.find((f) => f.key === k)

  const basic = ['defaultProvider', 'count', 'aspect', 'quality', 'pollinationsEnabled',
    'attachMode', 'autoDiscover', 'qualityPrompt', 'outDir']
    .map((k) => byKey(k)).filter(Boolean).map(fieldNode)

  const advanced = ['requestTimeoutMs'].map((k) => byKey(k)).filter(Boolean).map(fieldNode)

  const children = []
  if (st.error) {
    children.push({ type: 'callout', text: t(`读取失败：${st.error}`, `Failed to read: ${st.error}`), tone: 'bad' })
  }
  // 顶部固定保存区：App 的 actions 一行 3 个以上会强制竖排，所以拆成两个 row。
  children.push({ type: 'text', text: { $: 'data.stageHint' }, tone: 'muted', style: { size: 'caption' } })
  children.push({ type: 'row', style: { columns: 'equal', gap: 'S' }, children: [
    { type: 'actions', items: [{ label: t('保存改动', 'Save changes'), action: 'saveAll', style: 'primary' }] },
    { type: 'actions', items: [{ label: t('撤销改动', 'Discard'), action: 'discardAll', style: 'plain' }] },
  ] })
  // 供应商相关（地址/密钥/模型/排序/自定义）统一在「供应商」标签页管理，
  // 这里不再重复一份，避免同一项配置出现两处入口。
  children.push({ type: 'collapsible', label: t('基本', 'Basic'), expanded: true, children: basic })
  children.push({ type: 'collapsible', label: t('高级', 'Advanced'), expanded: false, children: advanced })
  return { v: 2, type: 'stack', title: t('画师 · 设置', 'Painter · Settings'), children }
}

// 自定义供应商编辑面板
let editDraft = null

function blankDraft(n, order) {
  return {
    key: `custom${n}`, name: `自定义 ${n}`, baseUrl: '',
    endpoint: '/v1/images/generations', modelsUrl: '/v1/models',
    model: '', keyEnv: '', apiKey: '', kind: 'openai', sizeSep: 'x', free: false, maxEdge: '',
    id: `custom-${Date.now()}`, enabled: true, order,
  }
}

/**
 * 「获取模型」的会话状态，供编辑面板使用。
 * 面板 view 为静态树，候选列表通过 data 绑定填值，故此处保存绑定所需的值。
 * fetched.key 标记这批候选所属的供应商（draft.key + baseUrl），供应商变更时清空，
 * 避免候选列表与勾选状态错位。
 */
let fetchedModels = { key: '', candidates: [], selected: [], note: '', hint: '' }
function fetchSessionKey(d) {
  return `${d?.key || ''}|${d?.baseUrl || ''}|${d?.modelsUrl || ''}`
}
function clearFetched() {
  fetchedModels = { key: '', candidates: [], selected: [], note: '', hint: '' }
}

/**
 * 从草稿供应商自身的 /models 拉取候选模型，仅做只读鉴权，不触发生图。
 * 归属即该供应商的 URL，与 probeAll 同源，不按模型名推断。
 * 生图模型（isImageModel）自动勾选；其余模型一并列出，由用户手动勾选。
 * 返回 { ok, candidates, selected, note, hint }。
 */
async function fetchModelsForDraft(d) {
  const fail = (note) => ({ ok: false, candidates: [], selected: [], note, hint: '' })
  try {
    const base = String(d.baseUrl || '').replace(/\/+$/u, '')
    let url = String(d.modelsUrl || '')
    if (url && !/^https?:/iu.test(url)) url = base + (url.startsWith('/') ? url : '/' + url)
    if (!url) url = vmgr.modelsUrlFromEndpoint(d.endpoint, d.baseUrl) || ''
    if (!/^https?:/iu.test(url)) return fail('先填 baseUrl 和 modelsUrl 再获取')

    // key 优先用刚粘贴的 apiKey；没有就读 keyEnv 指向的凭据（与 probeAll 同源）。
    let key = String(d.apiKey || '').trim()
    if (!key && d.keyEnv) key = String(credsOf()[d.keyEnv] || '').trim()
    if (!key) return fail('缺 API Key：填 keyEnv 或粘贴 API Key')

    const res = await fetch(url, {
      headers: {
        Authorization: 'Bearer ' + key,
        accept: 'application/json',
        // 中转站（nachoneko / opencode）走 Cloudflare，缺 UA 会被 1010 拦成 403。
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      },
      signal: AbortSignal.timeout(20_000),
    })
    if (res.status === 401 || res.status === 403) return fail(`鉴权失败（HTTP ${res.status}）：key 无效或无权限`)
    if (res.status === 404) return fail('这家网关不支持 /models（HTTP 404），只能手动填模型名')
    if (!res.ok) return fail(`拉取失败（HTTP ${res.status}）`)

    let j
    try { j = await res.json() } catch { return fail('返回不是 JSON，无法解析模型列表') }
    const entries = Array.isArray(j?.data) ? j.data : (Array.isArray(j) ? j : [])
    if (entries.length === 0) return fail('模型列表为空（网关没返回 data）')

    // 列出全部模型：生图模型排在前面并自动勾选，其余模型列出供用户手动勾选。
    const seen = new Set()
    const all = []
    for (const m of entries) {
      const id = m?.id
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue
      seen.add(id)
      const image = isImageModel(id, m?.domain)
      all.push({ id, image })
    }
    all.sort((a, b) => Number(b.image) - Number(a.image) || a.id.localeCompare(b.id))
    const candidates = all.map(({ id, image }) => ({
      label: id, value: id,
      description: image ? '识别为生图 · 已勾选' : '未识别 · 可手动勾选',
    }))
    const selected = all.filter((x) => x.image).map((x) => x.id)
    const unrecognized = all.length - selected.length
    return {
      ok: true, candidates, selected,
      note: `拉到 ${all.length} 个模型，自动勾选 ${selected.length} 个生图模型`,
      hint: `生图模型已排前并勾上；其余 ${unrecognized} 个未识别，可手动勾选纠错`,
    }
  } catch (e) {
    return fail(`获取失败：${e?.name === 'TimeoutError' ? '超时' : (e?.message || '网络错误')}`)
  }
}

function vendorEditData() {
  const d = editDraft ?? blankDraft(1, 0)
  return {
    d_key: String(d.key ?? ''), d_name: String(d.name ?? ''),
    d_baseUrl: String(d.baseUrl ?? ''), d_endpoint: String(d.endpoint ?? ''),
    d_modelsUrl: String(d.modelsUrl ?? ''), d_model: String(d.model ?? ''),
    d_keyEnv: String(d.keyEnv ?? ''), d_kind: String(d.kind ?? 'openai'),
    d_hint: editDraft ? `正在编辑：${d.name || d.key}（保存后写入列表）` : '还没有选中条目',
    // 「获取模型」的绑定值：候选 options + 当前勾选 + 状态文案。
    d_candidates: fetchedModels.candidates,
    d_selected: fetchedModels.selected,
    d_fetchNote: fetchedModels.note,
    d_fetchHint: fetchedModels.hint,
  }
}

function vendorIsOn(v) { return v?.enabled !== false }

/**
 * 「供应商」标签页：没有草稿时是总表（新增/编辑/排序/启停），
 * 有草稿时切成编辑表单。之前这里无条件渲染空表单，导致打开就是一张
 * 空白的「编辑供应商」，既看不到列表也选不中任何一项。
 */
function vendorManagerView(caps) {
  const zh = caps?.locale !== 'en'
  const t = (a, b) => (zh ? a : b)
  if (editDraft) return vendorEditView(caps)
  const vlist = vendorsNow()
  const children = [
    { type: 'text', text: t('新增、编辑、排序、启停都在这一页；地址/密钥在「编辑」里改。',
      'Add, edit, reorder and toggle providers here; URL and keys live under Edit.'),
      tone: 'muted', style: { size: 'caption' } },
    { type: 'actions', items: [{ label: t('加自定义供应商', 'Add provider'), action: 'vAdd', style: 'primary' }] },
  ]
  if (vlist.length === 0) {
    children.push({ type: 'text', text: t('还没有供应商。', 'No providers yet.'), tone: 'muted', style: { size: 'caption' } })
  }
  for (const v of vlist) {
    const on = vendorIsOn(v)
    const mark = v.apiKey ? t('有 key', 'key') : (v.keyEnv ? v.keyEnv : t('无 key', 'no key'))
    children.push({
      type: 'row', style: { columns: [3, 1, 1], gap: 'S', align: 'center' }, children: [
        { type: 'text', text: `${v.name || v.key}${on ? '' : t('（停用）', ' (off)')}\n${v.kind || 'openai'} · ${mark}`,
          tone: on ? undefined : 'muted', style: { size: 'caption' } },
        { type: 'actions', items: [{ label: t('编辑', 'Edit'), action: { id: 'vEdit', args: { id: v.id, key: v.key } } }] },
        { type: 'actions', items: [{ label: on ? t('停用', 'Off') : t('启用', 'On'),
          action: { id: 'vToggle', args: { id: v.id, key: v.key } } }] },
      ],
    })
  }
  children.push({ type: 'actions', items: [{ label: t('恢复默认供应商', 'Reset providers'), action: 'vReset', style: 'plain' }] })
  return { v: 2, type: 'stack', title: t('供应商', 'Providers'), children }
}

function vendorEditView() {
  const d = editDraft ?? blankDraft(1, 0)
  const tf = (label, k, ph) => ({
    type: 'textField', label, bind: `data.d_${k}`,
    value: String(d[k] ?? ''), onChange: `ed:${k}`, placeholder: ph,
  })
  return { v: 2, type: 'stack', title: '编辑供应商', children: [
    { type: 'text', text: { $: 'data.d_hint' }, tone: 'muted', style: { size: 'caption' } },
    tf('标识 key', 'key', 'custom1 / my-relay'),
    tf('显示名称', 'name', '自定义 1'),
    tf('baseUrl', 'baseUrl', 'https://api.example.com（只填域名）'),
    tf('endpoint', 'endpoint', '/v1/images/generations 或完整地址'),
    tf('默认模型', 'model', 'model-id'),
    { type: 'select', label: '类型 kind', bind: 'data.d_kind', value: String(d.kind || 'openai'),
      onChange: 'ed:kind', options: ['mm', 'wanx', 'openai', 'pollinations'].map((k) => ({ label: k, value: k })) },
    tf('keyEnv', 'keyEnv', '凭据文件里的变量名，如 AGNES_API_KEY'),
    tf('清晰度上限（最长边，0=按通道默认）', 'maxEdge', '2048'),
    { type: 'textField', label: 'API Key（保存后不回显）', bind: 'data.d_apiKey',
      value: '', onChange: 'ed:apiKey', placeholder: '粘贴新 key；留空=不改' },
    // 获取模型：填写地址与 key 后触发，列出该供应商 /models 中的图片模型。
    { type: 'actions', items: [{ label: '获取模型', action: 'vFetchModels', style: 'primary' }] },
    { type: 'text', text: { $: 'data.d_fetchNote' }, tone: 'muted', style: { size: 'caption' } },
    { type: 'options', id: 'vModelPick', multi: true,
      options: { $: 'data.d_candidates' }, selected: { $: 'data.d_selected' } },
    { type: 'row', style: { columns: 'equal', gap: 'S' }, children: [
      { type: 'actions', items: [{ label: '上移', action: { id: 'vMove', args: { id: d.id, key: d.key, dir: -1 } } }] },
      { type: 'actions', items: [{ label: '下移', action: { id: 'vMove', args: { id: d.id, key: d.key, dir: 1 } } }] },
    ] },
    { type: 'actions', items: [
      { label: '保存', action: 'vEditSave', style: 'primary' },
      { label: '取消', action: 'vEditCancel', style: 'plain' },
    ] },
  ] }
}

/**
 * 面板要显示的模型行。
 *
 * 数据来源，按可信度排序：
 *   1. 上次探测从 /models 得到的清单（cache.discovered[供应商]）
 *   2. 供应商配置中声明的 models / model，用于离线与探测失败时兜底
 *   3. VIRTUAL_ROWS，工具类条目，不从 /models 发现
 */
function allRows() {
  const rows = []
  const seen = new Set()
  const vendors = enabledVendorsNow()
  const enabledKeys = new Set(vendors.map((v) => v.key))
  // 归属索引：探测结果优先，其次配置声明，最后是虚拟工具条目。
  // 全局唯一的归属来源（buildProviderIndex）。
  const providerIndex = buildProviderIndex()
  const provOf = (id) => providerIndex.get(id) || ''

  // 用户在「获取模型」中勾选的模型会写入供应商的 models 数组，
  // 即使自动识别无法判断也需显示，以保证手动勾选生效。
  const declaredSet = new Set()
  for (const v of vendors) for (const m of declaredModelsOf(v)) declaredSet.add(m)

  const rowKey = (kind, provider, id) => `${kind}:${provider || 'ungrouped'}:${id}`

  /** 模型所属供应商是否启用。显式归属优先，避免同名模型串到另一家。 */
  const isEnabled = (id, explicitProvider) => {
    const prov = explicitProvider ?? provOf(id)
    if (prov === '') return true
    return enabledKeys.has(prov)
  }

  /** 模型所属供应商的显示名（用于副标题）。 */
  const capOf = (id, fallbackCap, explicitProvider) => {
    const prov = explicitProvider ?? provOf(id)
    if (prov !== '') {
      if (GROUP_LABEL[prov] !== undefined) return GROUP_LABEL[prov]
      const v = vendors.find((x) => x?.key === prov)
      if (v !== undefined) return v.name || v.key
      return prov
    }
    return fallbackCap ?? ''
  }

  const add = (id, fallbackCap, explicitProvider) => {
    if (typeof id !== 'string' || id === '') return
    if (!isEnabled(id, explicitProvider)) return
    const provider = explicitProvider ?? provOf(id)
    const kind = VIDEO_NAME_RE.test(id) || VIDEO_ID_RE.test(id) ? 'video' : 'image'
    const key = rowKey(kind, provider, id)
    if (seen.has(key)) return
    if (kind === 'video') {
      seen.add(key)
      rows.push({ id, label: id, cap: `视频 · ${fallbackCap || provider}`, status: 'probe',
        _vendor: provider, _video: true, _videoProvider: provider })
      return
    }
    // 已知 3D/音频模型不进入图片区；手工声明只用于挽救“未识别”的图片模型。
    if (THREE_D_ID_RE.test(id) || /audio|speech|(?:^|[-_])tts(?:[-_]|$)/iu.test(id)) return
    // 自动识别失败时，再检查是否为用户手动勾选声明的模型。
    if (!isImageModel(id) && !declaredSet.has(id)) return
    seen.add(key)
    const meta = MODEL_META[id]
    rows.push({
      id,
      label: meta?.label ?? id,
      cap: meta?.cap ?? capOf(id, fallbackCap, explicitProvider),
      status: meta?.status ?? 'probe',
      _vendor: provider,
    })
  }

  // 1) 上次探测从各家 /models 拿到的真实清单（按 vendor key 存，天然 URL 归属）
  try {
    const discovered = cacheNow().discovered ?? {}
    for (const [provider, list] of Object.entries(discovered)) {
      if (!Array.isArray(list)) continue
      for (const id of list) add(id, '', provider)
    }
  } catch { /* 还没有探测缓存 */ }
  // 2) 供应商配置里声明、但探测没覆盖到的模型（离线 / 探测失败时兜底）。
  //    归属是配置里的 v.key，不再靠模型名猜。
  for (const v of vendors) {
    for (const m of declaredModelsOf(v)) add(m, v.name || v.key, v.key)
  }
  // 3) 虚拟条目（工具类，/models 里不会有）
  for (const extra of VIRTUAL_ROWS) {
    const provider = provOf(extra.id) || 'workbuddy'
    const key = rowKey('image', provider, extra.id)
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ ...extra, _vendor: provider })
  }

  // 视频模型：WorkBuddy 官方目录带 text-to-video / image-to-video 的条目。
  // 画师已直连 WorkBuddy 视频网关，所有视频行统一走 generate_video。
  try {
    const cachedVideos = cacheNow().videos ?? []
    const vlist = Array.isArray(cachedVideos) ? cachedVideos : []
    for (const v of vlist) {
      if (!v || typeof v.id !== 'string') continue
      const provider = v.vendor || 'workbuddy'
      const key = rowKey('video', provider, v.id)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ id: v.id, label: v.name || v.id, cap: '视频 · generate_video', status: 'tool', _vendor: provider, _video: true, _videoProvider: provider })
    }
  } catch { /* 还没有探测缓存 */ }

  // 语音合成（Edge TTS）：画师自己不出音频，选它则让模型调用 generate_audio。
  for (const a of AUDIO_ROWS) {
    const key = rowKey('audio', 'edge-tts', a.id)
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ id: a.id, label: a.label, cap: '语音 · generate_audio', status: 'tool', _vendor: 'audio', _audio: true, _voice: a.voice })
  }

  const vendorRank = (k) => {
    const i = GROUP_ORDER.indexOf(k)
    return i < 0 ? 99 : i
  }
  rows.sort((a, b) => tierOf(a.id) - tierOf(b.id)
    || vendorRank(a._vendor) - vendorRank(b._vendor)
    || String(a.id).localeCompare(String(b.id)))
  return rows
}

/** 调试用：返回面板使用的行与分组，不改变任何状态。 */
export function pickerDebugRows() {
  return { rows: allRows(), media: buildMediaSections({}) }
}

export function pickerDebugView() {
  return drawerView({ locale: 'zh' })
}

/** 调试用：按面板打开顺序刷新一次供应商后返回行数据。 */
export async function pickerDebugRefresh() {
  await refreshVendors()
  return { vendors: vendorsNow().map((v) => ({ key: v.key, enabled: v.enabled !== false, n: (v.models || []).length })), ...pickerDebugRows() }
}

/**
 * 用探测结果生成展示行。status 优先取探测值，没探测到就用 'probe'。
 * 「可用」的行显示在前，不可用的沉底但保留（用户能看到真实状态）。
 */
function buildRows(statusMap) {
  return allRows().map((r) => {
    const st = statusMap[r.id] ?? r.status ?? 'probe'
    const meta = STATUS[st] || STATUS.probe
    const usable = st === 'ok' || st === 'free' || st === 'tool'
    const trailing = st === 'free' ? '免费' : st === 'tool' ? '工具' : usable ? '已验证'
      : meta.badge.replace(/^[✓✗·⚠🔒]\s*/u, '')
    return {
      title: r.label,
      subtitle: r.cap,
      trailing,
      tone: meta.tone,
      _r: r,
      _st: st,
      _usable: usable,
      _group: r._vendor || 'ungrouped',
    }
  })
}

// 首屏按媒体类型分区；每个分区列出前几家供应商的折叠块，控制节点数。
const MEDIA_SECTION_ORDER = ['image', 'video', 'audio']
const MEDIA_SECTION_LABEL = { image: '图片', video: '视频', audio: '语音' }
const PROVIDER_BLOCK_LIMIT = { image: 10, video: 6, audio: 1 }
// 单家供应商默认展示的模型行数；超出部分点「显示全部」再展开。
const GROUP_ROW_LIMIT = 8
// 记住用户展开过哪些供应商块（键：分区:供应商 key）。
const expandedGroups = new Set()
function groupKeyOf(section, group) {
  return `${section.key}:${group.key}`
}


function mediaSectionOf(r) {
  const raw = r?._r ?? r
  if (raw?._audio === true) return 'audio'
  if (raw?._video === true) return 'video'
  return 'image'
}

function providerOfRow(r) {
  const raw = r?._r ?? r
  const section = mediaSectionOf(raw)
  if (section === 'audio') return 'edge-tts'
  if (section === 'video') return raw?._videoProvider || 'workbuddy'
  return raw?._vendor || r?._group || 'ungrouped'
}

/** 三段式参数同时用于旧动作别名与当前胶囊的 action.args。 */
function pickSpecForRow(r) {
  const raw = r?._r ?? r
  const section = mediaSectionOf(raw)
  const provider = providerOfRow(raw)
  let tool = 'generate_image'
  if (section === 'audio') tool = 'generate_audio'
  else if (section === 'video') tool = 'generate_video'
  // workbuddy_draw_image 虚拟行也走 generate_image（provider=workbuddy）：
  // 生图/改图已统一进画师，不再把行 id 当桥接工具名。
  else if (String(raw?.id ?? '').startsWith('trae_')) tool = raw.id
  const model = section === 'audio' ? raw?._voice : raw?.id
  return { tool, provider, model }
}

function pickViewActionForRow(r) {
  return { id: 'pick', args: pickSpecForRow(r) }
}

function providerDisplayName(key) {
  let label = key
  if (key === 'edge-tts' || key === 'audio') label = 'Edge TTS'
  else if (key === '' || key === 'ungrouped') label = '通用网关'
  else {
    try {
      const v = (vendorCache?.vendors || []).find((x) => x?.key === key)
      if (v?.name || v?.label) label = v.name || v.label
      else label = GROUP_LABEL[key] ?? PROVIDER_LABEL[key] ?? key
    } catch { label = GROUP_LABEL[key] ?? PROVIDER_LABEL[key] ?? key }
  }
  return String(label || '供应商').replace(/^custom-/u, '').replace(/ · 宿主池$/u, '')
}

/** 把全部状态行整理成图片 / 视频 / 语音三区，供应商归属不被可用性拆散。 */
function buildMediaSections(statusMap) {
  const rows = buildRows(statusMap)
  const sections = MEDIA_SECTION_ORDER.map((key) => ({ key, label: MEDIA_SECTION_LABEL[key], groups: new Map() }))
  for (const row of rows) {
    const sectionKey = mediaSectionOf(row)
    const providerKey = providerOfRow(row)
    const section = sections.find((x) => x.key === sectionKey)
    if (!section.groups.has(providerKey)) section.groups.set(providerKey, [])
    section.groups.get(providerKey).push({
      title: row.title,
      subtitle: row.subtitle,
      trailing: row.trailing,
      tone: row.tone,
      icon: sectionKey === 'image' ? 'image' : sectionKey === 'video' ? 'video' : 'audio',
      usable: row._usable === true,
      action: pickViewActionForRow(row),
    })
  }
  for (const section of sections) {
    section.groups = [...section.groups.entries()]
      .map(([key, items]) => ({
        key,
        name: providerDisplayName(key),
        rows: items,
        usable: items.filter((x) => x.usable).length,
      }))
      // 有可用模型的供应商排前面；同档内按固定顺序，再按名字。
      .sort((a, b) => {
        if ((a.usable > 0) !== (b.usable > 0)) return a.usable > 0 ? -1 : 1
        const ia = GROUP_ORDER.indexOf(a.key)
        const ib = GROUP_ORDER.indexOf(b.key)
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name)
      })
  }
  return {
    sections,
    totalCount: rows.length,
    verifiedCount: rows.filter((r) => r._st === 'ok').length,
    pendingCount: rows.filter((r) => r._st === 'probe').length,
  }
}

/**
 * 每家供应商一个原生折叠块，标题是供应商名与模型数量。
 *
 * 折叠块里直接是模型列表：点一行就等于选中那个模型，不需要「先点供应商、
 * 再点模型」两步。首屏默认展开每区的第一家，其余收起，节点数与屏高都可控。
 */
function mediaSectionNodes(section) {
  const nodes = [{ type: 'text', text: section.label, style: { size: 'title', weight: 'bold' } }]
  if (section.groups.length === 0) {
    nodes.push({ type: 'text', text: '暂无供应商', tone: 'muted', style: { size: 'caption' } })
    return nodes
  }
  const limit = PROVIDER_BLOCK_LIMIT[section.key]
  const groups = section.groups.slice(0, limit)
  groups.forEach((group, index) => {
    const key = groupKeyOf(section, group)
    const open = expandedGroups.has(key)
    const shown = open || group.rows.length <= GROUP_ROW_LIMIT ? group.rows : group.rows.slice(0, GROUP_ROW_LIMIT)
    const children = [{ type: 'list', items: shown.map((row) => ({
      title: row.title,
      subtitle: row.subtitle,
      trailing: row.trailing,
      tone: row.tone,
      icon: row.icon,
      action: row.action,
    })) }]
    // 一家几十个模型会把这一块拉得很长：默认只列前几个，其余点开再看。
    if (group.rows.length > GROUP_ROW_LIMIT) {
      children.push({ type: 'actions', items: [{ label: open ? '收起' : `显示全部 ${group.rows.length} 个`,
        action: { id: 'toggleGroup', args: { id: key } } }] })
    }
    nodes.push({
      type: 'collapsible',
      label: `${group.name} · ${group.rows.length}`,
      expanded: index === 0,
      children,
    })
  })
  if (section.groups.length > groups.length) {
    nodes.push({ type: 'text', text: `另有 ${section.groups.length - groups.length} 家供应商，请在「供应商」页调整`, tone: 'muted', style: { size: 'caption' } })
  }
  return nodes
}

// 生成面板 actions：auto 与每个 pick:<id>。
// 各 handler 记录点按内容与 settings.mutate 结果，写入 dsh-imagegen.actions.log。
const ACTION_LOG = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-go', 'dsh-imagegen.actions.log')
/**
 * 日志落盘前脱敏。
 * 字典类配置（apiKeys / baseUrls / models）中的 key 与 apiKey 字段值一律打码。
 */
const SECRET_HINT = /key|token|secret|password|credential/iu
function redactForLog(value) {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return value.length > 8 ? `${value.slice(0, 2)}***${value.slice(-2)}(len=${value.length})` : '***'
  }
  if (Array.isArray(value)) return value.map(redactForLog)
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactForLog(v)
    return out
  }
  return value
}
function logAction(row) {
  try {
    // 密钥类的 action：连 event.value 一起抹掉，不保留首尾片段。
    const secretAction = /apiKey/iu.test(String(row?.action ?? ''))
    const safe = {}
    for (const [k, v] of Object.entries(row)) {
      const sensitive = SECRET_HINT.test(k) || /apiKeys|apiKey/iu.test(k) || (secretAction && k === 'value')
      safe[k] = sensitive ? '***' : redactForLog(v)
    }
    appendFileSync(ACTION_LOG, JSON.stringify({ at: new Date().toISOString(), ...safe }) + '\n', { mode: 384 })
  } catch {}
}

/**
 * 从动作事件中定位要操作的供应商。
 *
 * 事件形状：`action: { id: 'vToggle', args: { id, key } }`，App 将 args 放入
 * `event.value`。此处 id 优先、key 兜底，两者皆无时返回 undefined。
 *
 * 缺少 id 的条目会使 `v.id === undefined` 同时命中多家供应商，
 * 因此需取得明确标识后再执行操作。
 */
function findVendorBy(list, value) {
  const id = value?.id
  const key = value?.key
  if (typeof id === 'string' && id !== '') {
    const hit = list.find((v) => v?.id === id)
    if (hit !== undefined) return hit
  }
  if (typeof key === 'string' && key !== '') {
    return list.find((v) => v?.key === key)
  }
  return undefined
}

const panelActions = {}
function def(id, fn) {
  panelActions[id] = async (scope, event) => {
    logAction({ action: id, phase: 'enter', eventAction: event?.action, value: event?.value, panel: event?.id })
    try {
      const result = await fn(scope, event)
      logAction({ action: id, phase: 'return', result })
      return result
    } catch (error) {
      logAction({ action: id, phase: 'throw', error: error?.message ?? String(error) })
      return { toast: `出错了：${error?.message ?? error}` }
    }
  }
}

// 供应商排序、启停、新增与恢复默认
// 全部走按钮，不需要用户输入名字；改完写回 imagegen-vendors.json，运行时立即生效。
def('vMove', async (_scope, event) => {
  const { dir } = event?.value ?? {}
  let position = 0
  await persistVendors((current) => {
    const list = current.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    const target = findVendorBy(list, event?.value)
    if (target === undefined) throw new Error('找不到这家供应商')
    const i = list.indexOf(target)
    const j = i + Number(dir)
    if (j < 0 || j >= list.length) throw new Error('已经到头了')
    const tmp = list[i]; list[i] = list[j]; list[j] = tmp
    position = j + 1
    return list
  })
  return { refresh: true, toast: `已移到第 ${position} 位` }
})

def('vToggle', async (_scope, event) => {
  let changed
  await persistVendors((current) => {
    const target = findVendorBy(current, event?.value)
    if (!target) throw new Error('找不到这家供应商')
    return current.map((v) => {
      if (v !== target) return v
      changed = { ...v, enabled: v.enabled === false }
      return changed
    })
  })
  if (!changed) return { toast: '找不到这家供应商' }
  const label = changed.name || changed.key || '这家供应商'
  return { refresh: true, toast: `${label} 已${changed.enabled === false ? '停用' : '启用'}` }
})

def('vReset', async () => {
  await persistVendors(vmgr.defaultVendors())
  return { refresh: true, toast: '已恢复默认供应商列表' }
})

// —— 自定义供应商：真正的入口是编辑面板，不再往列表里塞空白项 ——
def('vAdd', () => {
  const list = vendorsNow()
  const n = list.filter((v) => String(v.id).startsWith('custom-')).length + 1
  editDraft = blankDraft(n, list.length)
  clearFetched()
  return { toast: '已新建草稿，填好字段再点保存', refresh: true }
})

def('vEdit', (_scope, event) => {
  const hit = findVendorBy(vendorsNow(), event?.value)
  if (hit === undefined) return { toast: '找不到这条供应商' }
  editDraft = { ...hit }
  // 已保存的 models 回填成「已勾选」，并放进候选列表，用户能直接看到/增删。
  const saved = Array.isArray(hit.models) ? hit.models : (hit.model ? [hit.model] : [])
  fetchedModels = {
    key: fetchSessionKey(editDraft),
    candidates: saved.map((id) => ({ label: id, value: id, description: '已保存的模型' })),
    selected: [...saved],
    note: saved.length ? `已保存 ${saved.length} 个模型，可点「获取模型」刷新` : '',
    hint: '',
  }
  return { toast: `正在编辑：${editDraft.name || editDraft.key}`, refresh: true }
})

// 编辑面板的字段暂存：只改内存草稿 + 回填显示，不写盘。
for (const field of ['key', 'name', 'baseUrl', 'endpoint', 'modelsUrl', 'model', 'keyEnv', 'kind', 'apiKey']) {
  def(`ed:${field}`, (_scope, event) => {
    const value = eventText(event)
    if (editDraft !== null) {
      editDraft = { ...editDraft, [field]: value }
      // 地址或标识变更后，已拉取的候选作废。
      if (['key', 'baseUrl', 'modelsUrl'].includes(field)) clearFetched()
    }
    // 密钥不回填：输入框自己保留用户刚敲的内容，视图数据里不放明文。
    return { patch: { [`d_${field}`]: field === 'apiKey' ? '' : value } }
  })
}

/** 从 options(multi) 事件中取出选中值数组，兼容不同 App 版本的包裹方式。 */
function selectedValues(event) {
  const raw = event?.value?.value ?? event?.value ?? event?.selected
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x !== '')
  if (typeof raw === 'string' && raw !== '') return [raw]
  return []
}

// 候选列表勾选变化：只更新草稿里的 selected，不写盘（点保存才落盘）。
def('vModelPick', (_scope, event) => {
  const picked = selectedValues(event)
  fetchedModels = { ...fetchedModels, selected: picked }
  return { patch: { d_selected: picked } }
})

// 「获取模型」：拉这家供应商自己的 /models（只读、零消耗），
// 自动勾出图片模型，结果用 patch 推回面板（不生图、不写盘）。
def('vFetchModels', () => {
  if (editDraft === null) return { toast: '先点「编辑」或「加自定义供应商」' }
  const draft = { ...editDraft }
  return {
    pending: { label: '正在获取模型', timeoutMs: 60_000 },
    result: async (_signal) => {
      const res = await fetchModelsForDraft(draft)
      if (res.ok && editDraft !== null) {
        // 记录这批候选所属的供应商，地址变更后不再沿用旧勾选。
        fetchedModels = {
          key: fetchSessionKey(editDraft),
          candidates: res.candidates,
          selected: res.selected,
          note: res.note,
          hint: res.hint,
        }
      } else {
        fetchedModels = { key: '', candidates: [], selected: [], note: res.note, hint: '' }
      }
      return {
        patch: {
          d_candidates: fetchedModels.candidates,
          d_selected: fetchedModels.selected,
          d_fetchNote: fetchedModels.note,
          d_fetchHint: fetchedModels.hint,
        },
        toast: res.ok ? `识别到 ${res.candidates.length} 个图片模型` : res.note.slice(0, 40),
      }
    },
  }
})

def('vEditSave', async () => {
  if (editDraft === null) return { toast: '没有正在编辑的条目' }
  const input = { ...editDraft }
  // 只有候选列表确实属于当前草稿的地址时才回写，避免把别家的模型串到这家。
  const hasFetched = fetchedModels.key !== '' && fetchedModels.key === fetchSessionKey(input)
  const selected = hasFetched ? [...fetchedModels.selected] : []
  await persistVendors((current) => {
    const list = current.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    const prev = list.find((v) => v.id === input.id)
    const draft = { ...input, order: Number.isInteger(input.order) ? input.order : list.length }
    if (!draft.apiKey && prev?.apiKey) draft.apiKey = prev.apiKey
    if (hasFetched) {
      draft.models = selected
      if (draft.models.length > 0 && !draft.models.includes(draft.model)) draft.model = draft.models[0]
    }
    const norm = vmgr.normalizeVendor(draft)
    if (!norm.ok) throw new Error(norm.error)
    const idx = list.findIndex((v) => v.id === norm.vendor.id)
    return idx >= 0 ? list.map((v, i) => (i === idx ? norm.vendor : v)) : [...list, norm.vendor]
  })
  editDraft = null
  return { toast: '供应商已保存', refresh: true }
})

def('vEditCancel', () => {
  editDraft = null
  return { toast: '已取消编辑', refresh: true }
})

// 手动刷新：探测均为只读鉴权请求，但需限制耗时（预算见下方注释）。
/**
 * 探测进行中的标记。
 *
 * 刷新状态最长等待 12 秒（TokenHub 响应时间通常在 6 至 9 秒），
 * 而 App 在点按约 3 秒后不再等待界面；引擎侧 promise 会继续执行并写入缓存，
 * 下次打开面板即可读到新数据。
 *
 * 该标记将并发刷新合并为一次，避免同时发出多条 /models 请求触发网关限流。
 */
let refreshInFlight = null
// 刚探测完的缓存短时间内视为新鲜：再点刷新直接回显，不重发 /models 请求。
const PROBE_FRESH_MS = 15_000
// 点按后最多等这么久。App 约 3 秒就不再等界面，探测慢（TokenHub 6-9 秒）
// 时必须先回话，否则用户看到的是「点了没反应」。
const REFRESH_WAIT_MS = 1_200

def('refresh', async () => {
  if (refreshInFlight === null) {
    const cache = cacheNow()
    const fresh = cache.at > 0 && Date.now() - cache.at < PROBE_FRESH_MS
    if (!fresh) {
      // 供应商列表与 /models 探测都在后台跑：宿主池读到 0 家（配置解析失败、
      // 网关超时）也不能挡住面板刷新。
      const job = (async () => {
        try { await refreshVendors() } catch { /* 沿用现有供应商列表 */ }
        return probeAll(allRows(), 12_000)
      })()
      refreshInFlight = job
      void job.then(() => { refreshInFlight = null }, () => { refreshInFlight = null })
    }
  }
  let map
  if (refreshInFlight !== null) {
    map = await Promise.race([
      refreshInFlight.catch(() => undefined),
      new Promise((resolve) => { setTimeout(() => resolve(undefined), REFRESH_WAIT_MS) }),
    ])
  } else {
    map = cacheNow().map ?? {}
  }
  const current = buildMediaSections(map ?? cacheNow().map ?? {})
  const line = `${current.verifiedCount} 已验证 · ${current.pendingCount} 待验证`
  // 探测在等待窗口内完成 → 当场按新结果重建视图；否则先回话，后台继续。
  return map !== undefined
    ? { refresh: true, toast: `已刷新：${line}` }
    : { refresh: true, toast: `正在验证（当前 ${line}），完成后再点一次「刷新状态」` }
})
def('auto', () => ({
  insert: `画一张：<在此写主体、风格、构图、光线、主色调>。用 generate_image，provider=auto，只自动选择一次；失败先把原因和候选告诉我，等我确认后再换，${outputPhrase()}。`,
  toast: '已插入自动生图指令',
}))

/** 写入单项配置：经 settings.mutate 写入 profile，与网页端设置页为同一份配置。 */
async function applySetting(key, rawValue) {
  const svc = currentSettings()
  if (svc === null) return { toast: '当前环境没有 settings 服务' }
  // 「输出方式」是二选一的 UI 开关，落成两个底层布尔：内嵌附件 / 仅链接。
  if (key === 'attachMode') {
    const mode = ['link', 'file'].includes(String(rawValue ?? '')) ? String(rawValue) : 'inline'
    const st = await readImagegenSettings(svc)
    try {
      await svc.mutate(SETTINGS_NS, [
        { op: 'set', path: ['attachToConversation'], value: mode !== 'file' },
        { op: 'set', path: ['inlineAttach'], value: mode === 'inline' },
      ], st.revision)
    } catch (error) {
      logAction({ action: 'set:attachMode', phase: 'mutate', error: error?.message ?? String(error) })
      return { toast: `保存失败：${error?.message ?? error}` }
    }
    await refreshSnapshot()
    // 面板值由 attachModeOf(settingsSnapshot.values) 派生，refreshSnapshot 可能被
    // snapshotInFlight 去重而返回旧快照。此处把刚写入的两个布尔直接落到本地快照，
    // 使下一次渲染即为新值。
    settingsSnapshot = {
      ...settingsSnapshot,
      values: {
        ...(settingsSnapshot.values ?? {}),
        attachToConversation: mode !== 'file',
        inlineAttach: mode === 'inline',
      },
      at: Date.now(),
    }
    const label = { inline: '内嵌附件', link: '仅链接', file: '只落盘' }[mode]
    return { patch: { set_attachMode: mode }, refresh: true, toast: `输出方式已设为「${label}」` }
  }
  const field = SETTING_FIELDS.find((f) => f.key === key)
  if (field === undefined) return { toast: '未知的设置项' }
  let value = rawValue
  if (field.type === 'toggle') value = rawValue === true || rawValue === 'true'
  else if (field.type === 'number') value = Number(rawValue)
  // 部分下拉取值为数字（如每次张数），需按 number 类型写回以通过 schema 校验。
  else if (field.type === 'select') {
    const n = Number(rawValue)
    value = rawValue !== '' && rawValue !== null && Number.isFinite(n) ? n : rawValue
  }
  const st = await readImagegenSettings(svc)
  const res = await writeImagegenSetting(svc, key, value, st.revision)
  logAction({ action: `set:${key}`, phase: 'mutate', value, revision: st.revision, ok: res.ok, error: res.error })
  if (!res.ok) return { toast: `保存失败：${res.error}` }
  await refreshSnapshot()
  const after = await readImagegenSettings(svc)
  logAction({ action: `set:${key}`, phase: 'after', snapshot: settingsSnapshot.values?.[key], described: after.values?.[key] })
  // patch 用刚写进去的值（不看 describe 的时机），界面立刻显示新值。
  return { patch: { [`set_${key}`]: value }, refresh: true, toast: `${field.label} 已保存` }
}

/** 暂存单项设置：仅记录在内存中，不写盘。 */
function stageSetting(key, rawValue) {
  pendingEdits.set(`s:${key}`, { kind: 'setting', key, value: rawValue })
  return { patch: { stageHint: stageHintText() } }
}

// 每个可编辑项一个固定 action id（视图里 onChange 直接引用它）。
// 字典类配置（baseUrls / apiKeys / models / maxEdge）的 staged:/setd: 动作
// 从未被任何视图引用，已删除；这类配置在网页设置页修改。
for (const f of SETTING_FIELDS) {
  def(`stage:${f.key}`, (_scope, event) => stageSetting(f.key, eventText(event)))
  // 保留 set: 动作以兼容旧视图，直接写入配置。
  def(`set:${f.key}`, (_scope, event) => applySetting(f.key, eventText(event)))
}

// ---------------------------------------------------------------------------
// 一次性保存与撤销
def('saveAll', async () => {
  const items = [...pendingEdits.entries()]
  if (items.length === 0) return { toast: '没有要保存的改动' }
  const failed = []
  let saved = 0
  for (const [stageKey, it] of items) {
    const r = await applySetting(it.key, it.value)
    const ok = r && typeof r.toast === 'string' && !r.toast.includes('失败')
    if (ok) { saved += 1; pendingEdits.delete(stageKey) }
    else failed.push(r?.toast ?? '未知错误')
  }
  if (failed.length) {
    // 失败项留在暂存区，用户改完可以只重试这几项，不用重新输入。
    return {
      toast: `已保存 ${saved} 项，${failed.length} 项失败：${failed[0]}`.slice(0, 60),
      refresh: true, patch: { stageHint: stageHintText() },
    }
  }
  return { toast: `已保存 ${saved} 项改动`, refresh: true, patch: { stageHint: stageHintText() } }
})

def('discardAll', () => {
  const n = pendingEdits.size
  pendingEdits.clear()
  return {
    toast: n === 0 ? '没有待撤销的改动' : `已撤销 ${n} 项改动`,
    refresh: true,
    patch: { stageHint: stageHintText() },
  }
})

// 当前视图统一使用 pick + args；不再为每个模型注册全局 id，避免同名模型互相覆盖。
function pickResult(r) {
    // 音频条目走 generate_audio；视频与图片都已统一进画师自己的工具。
    if (r._audio === true) {
      return {
        insert: `说一段：<要朗读的文字>。用 generate_audio 工具合成语音，voice=${r._voice}，存成 mp3。`,
        toast: `已选 ${r.label}`,
      }
    }
    if (r._video === true) {
      if ((r._videoProvider || 'workbuddy') === 'workbuddy') {
        return {
          insert: `生成一段视频：<写清人物形象（有参考图时沿用参考图的人物形象）、动作、镜头与光线>。用 generate_video 工具，provider=workbuddy，model=${r.id}，seconds=5，resolution=720P，按次扣积分、结果里会报实际消耗。需要首尾帧时传 image（首帧）/ last_image（尾帧）；要多张图、视频或音频锁住角色与场景时用 reference_images / reference_videos / reference_audios（参考模式，能不能用看该模型在目录里的声明）。只提交一次；中断时保留 task_id 并告诉我，恢复时再传 task_id。`,
          toast: `已选 ${r.label}`,
        }
      }
      return {
        insert: `生成一段视频：<画面描述：主体、动作、镜头、光线>。用 generate_video 工具，provider=${r._videoProvider}，model=${r.id}，seconds=4，aspect=9:16。只提交一次；中断时保留 task_id 并告诉我，恢复时再传 task_id。`,
        toast: `已选 ${r.label}`,
      }
    }
    // 图片类一律走 generate_image：Trae 与 WorkBuddy 都是 kind 供应商，
    // 画师的尺寸/画幅/输出方式参数才真正生效；WorkBuddy 改图也在 generate_image
    // 里（带 image 入参走 /v2/images/edits），不再指去桥接工具。
    if (r.id === 'workbuddy_draw_image') {
      return {
        insert: `画一张：<在此写主体、风格、构图、光线、主色调>；改图则附上参考图并写清修改要求（多张参考图用 images 数组传，全部都会用上）。用 generate_image，provider=workbuddy（生图/改图都走画师，按张扣积分、结果里会报实际消耗），${outputPhrase()}；只调用一次，失败先告诉我，不要自动换模型或供应商。`,
        toast: `已选 ${r.label}`,
      }
    }
    return {
      insert: `画一张：<在此写主体、风格、构图、光线、主色调>。用 generate_image，provider=${r._vendor || 'auto'}，model=${r.id}，${outputPhrase()}；只调用这个组合一次，失败先告诉我，不要自动换模型或供应商。`,
      toast: `已选 ${r.label}`,
    }
}

// 原生 action id 不允许斜杠；当前视图用 args 传同一份 tool/provider/model。
// 展开/收起某家供应商的完整模型列表（面板默认只列前 GROUP_ROW_LIMIT 个）。
def('toggleGroup', (_scope, event) => {
  const id = String(event?.value?.id ?? '')
  if (id === '') return { toast: '没有可展开的分组' }
  if (expandedGroups.has(id)) expandedGroups.delete(id)
  else expandedGroups.add(id)
  return { refresh: true }
})

def('pick', (_scope, event) => {
  const value = event?.value ?? {}
  const row = allRows().find((r) => {
    const spec = pickSpecForRow(r)
    return spec.tool === value.tool && spec.provider === value.provider && spec.model === value.model
  })
  return row ? pickResult(row) : { toast: '找不到这个模型' }
})

/**
 * 画师抽屉：生图模型、设置、供应商三个分区收为标签页。
 *
 * 单个抽屉配合 App 的 tabs 组件切换标签，各分区 children 直接拼接，
 * 数据绑定前缀互不冲突（设置用 set_*，供应商草稿用 d_*）。
 */
function drawerView(caps) {
  const zh = caps?.locale !== 'en'
  const t = (a, b) => (zh ? a : b)
  return {
    v: 2, type: 'tabs', title: t('画师', 'Painter'),
    items: [
      { label: t('生成', 'Create'), children: paintersView().children },
      { label: t('设置', 'Settings'), children: settingsView(caps).children },
      { label: t('供应商', 'Providers'), children: vendorManagerView(caps).children },
    ],
  }
}

/** 画师面板视图：图片、视频、语音三区，每家供应商一个折叠块，块内直接点选模型。 */
function paintersView() {
  const cache = cacheNow()
  const media = buildMediaSections(cache.map ?? {})
  const when = cache.at > 0
    ? new Date(cache.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : ''
  const children = [
    { type: 'text', text: `${media.verifiedCount} 已验证 · ${media.pendingCount} 待验证 · 共 ${media.totalCount}${when === '' ? '' : ` · ${when} 刷新`}`,
      tone: 'muted', style: { size: 'caption' } },
  ]

  const otherCount = Object.values(cache.discoveredOther ?? {}).reduce((n, v) => n + (Number(v) || 0), 0)
  const otherNote = otherCount > 0 ? `另有 ${otherCount} 个其他媒体模型未列出` : ''
  const hasFree = (cache.map && Object.values(cache.map).some((st) => st === 'free')) === true
  const notes = [
    hasFree ? '免费源 Pollinations 限流 1 张 / 45 秒；一次要 4 张会排队约 3 分钟' : '',
    otherNote,
  ].filter(Boolean)
  if (notes.length > 0) {
    children.push({ type: 'text', text: notes.join('；'), tone: hasFree ? 'warn' : 'muted',
      style: { size: 'caption' } })
  }

  media.sections.forEach((section, index) => {
    if (index > 0) children.push({ type: 'divider' })
    const nodes = mediaSectionNodes(section)
    children.push(nodes[0])
    if (section.key === 'image') {
      children.push({ type: 'row', style: { columns: 'equal', gap: 'S' }, children: [
        { type: 'actions', items: [{ label: '自动选择', action: 'auto', style: 'primary' }] },
        { type: 'actions', items: [{ label: '刷新状态', action: 'refresh', style: 'plain' }] },
      ] })
    }
    children.push(...nodes.slice(1))
  })
  return { v: 2, type: 'stack', title: '画师 · 生成', children }
}

/**
 * 安装画师（原生侧），由 imagegen 主模块调用。
 *
 * 模型清单与生图工具共用同一份 imagegen-vendors.json，避免两处不一致。
 *
 * 视图在打开面板时按磁盘缓存与配置快照生成静态树与字面值，不依赖 data 推送。
 */
export function installPicker(ctx) {
  // settings service：读写 profile 里 imagegen 的配置（与网页端设置页同一份）。
  let settingsSvc = null
  try {
    ctx.inject(['settings'], (child) => {
      settingsSvc = child.settings ?? null
      settingsServiceRef = settingsSvc
      // 引擎起来先把配置读进快照，设置面板第一次打开就有值。
      if (settingsSvc !== null) void refreshSnapshot()
      // 供应商有序列表也先读进来，排序面板不用等用户点刷新。
      void refreshVendors().catch(() => {})
    })
  } catch { /* 没有 settings service 就只做只读展示 */ }

  ctx.inject(['dshGo'], (scope) => {
    // 胶囊点按 → 打开画师面板（composer.actions 不支持静态 panel，用 on 返回 open）
    scope.dshGo.on('pickPainter', () => ({ open: 'panel:painters' }))

    scope.dshGo.panel('painters', {
      // 视图构建出任何异常都不能让整个面板变「插件出错」：
      // 退化成一条可读的错误提示，用户至少能看到原因和重试入口。
      view: (caps) => {
        try { return drawerView(caps) }
        catch (err) {
          return { v: 2, type: 'stack', title: '画师', children: [
            { type: 'callout', text: `面板构建失败：${String(err?.message || err).slice(0, 160)}`, tone: 'bad' },
            { type: 'text', text: '这是画师插件自身的错误，不是你的配置问题。', tone: 'muted', style: { size: 'caption' } },
          ] }
        }
      },
      data: (_scope, emit) => {
        const push = () => {
          let view = {}
          try { view = { ...view, ...settingsData() } } catch {}
          try { view = { ...view, ...vendorEditData() } } catch {}
          emit(view)
        }
        push()
        void refreshSnapshot().then((snap) => { if (!snap.error) push() }).catch(() => {})
        return () => {}
      },
      actions: panelActions,
    })

    // 兜底：拿不到 settings 注入时，第一次打开面板前也试一次快照。
    if (settingsSvc === null) void refreshSnapshot()
  })
}
