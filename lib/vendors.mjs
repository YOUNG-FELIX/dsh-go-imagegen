// imagegen 供应商管理：预设库、有序列表（顺序即优先顺序）、可用性测试与配置热读。
//
// 配置文件为 ~/.dsh/imagegen-vendors.json，设置页通过 /imagegen/vendors 读写，
// 生成时热读，改动即时生效，无需重启。
import { readFile, mkdir, open, rename, unlink } from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { lookup } from 'node:dns/promises'

const DSH_DIR = process.env.DSH_HOME || join(homedir(), '.dsh')
export const VENDOR_FILE = join(DSH_DIR, 'imagegen-vendors.json')

// ---------------------------------------------------------------------------
// 凭据文件（.credentials.yaml）的共享读取口径。
// 运行时（index.js 的 resolveKey）与原生面板（picker.mjs 的 credsOf / 探测）
// 必须共用同一套候选路径、同一份 refs 解析与同一张 key 名表，否则面板显示的
// 「有没有 key」会与运行时实际取 key 的结果对不上。
// ---------------------------------------------------------------------------

/** 候选凭据文件路径：DSH_HOME 优先，其次 ~/.dsh。不写死任何部署专用绝对路径。 */
export function credentialFileCandidates() {
  const out = [join(DSH_DIR, '.credentials.yaml')]
  try { out.push(join(homedir(), '.dsh', '.credentials.yaml')) } catch {}
  return [...new Set(out)]
}

/**
 * 解析 .credentials.yaml 的 refs: 段（格式固定，不引入 yaml 依赖）。
 *
 * 宿主用 yaml 库写这份文件，refs 段是**跨行流式映射**：
 *   refs:
 *     {
 *       CUSTOM_NACHO_API_KEY: sk-xxx,
 *       OTHER_KEY: 'sk-yyy',
 *     }
 * 旧实现按「单行 KEY: value」正则逐行取值，遇到 `KEY: value,` 时把行尾
 * 逗号当成值的一部分（sk-xxx,），发到网关就是 401 Invalid token；
 * 流式映射里的引号值也会多带一层引号。现在统一走 yamlScalar 口径：
 * 逗号是流式映射的分隔符，不是值的一部分。
 */
export function parseCredentialRefs(text) {
  const map = {}
  const lines = String(text).split(/\r?\n/u)
  // 先定位 refs: 段（顶层键，正文可能带缩进），再把整段交给 YAML 标量口径。
  let start = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\t/gu, '  ')
    if (start < 0) {
      if (/^refs:\s*(?:#.*)?$/u.test(line)) start = i + 1
      continue
    }
    // 缩进回到顶层即离开 refs 段
    if (line.trim() !== '' && !/^\s/u.test(line) && !/^#/u.test(line.trim())) { end = i; break }
  }
  if (start < 0) return map

  // refs: 段可能是三种写法，逐个识别：
  //   1) 流式映射：refs: 之后是一个跨行 {...} 块
  //   2) 单行映射：refs: { K: v, J: w }
  //   3) 块映射：refs: 之后是缩进的 KEY: value 行
  const body = lines.slice(start, end)
  const firstIdx = body.findIndex((l) => l.trim() !== '' && !/^\s*#/u.test(l.trim()))
  if (firstIdx < 0) return map

  // 写法 1：跨行流式映射
  const firstLine = body[firstIdx].trim()
  if (firstLine.startsWith('{')) {
    const collected = [firstLine]
    let depth = 0
    for (let i = firstIdx; i < body.length; i++) {
      const t = body[i].trim()
      if (i > firstIdx) collected.push(t)
      depth += countYamlBraces(t)
      if (depth <= 0 && i >= firstIdx) break
    }
    const obj = yamlScalar(collected.join(' '))
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v !== '') map[k] = v
      }
    }
    return map
  }

  // 写法 2：单行映射
  const inline = /^refs:\s*(\{.*\})\s*(?:#.*)?$/u.exec(lines[start - 1])
  if (inline) {
    const obj = yamlScalar(inline[1].trim())
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v !== '') map[k] = v
      }
    }
    return map
  }

  // 写法 3：块映射，每行 KEY: value
  for (const raw of body) {
    const line = raw.replace(/\t/gu, '  ')
    if (line.trim() === '' || /^\s*#/u.test(line)) continue
    const m = /^\s+([A-Za-z0-9_]+):\s*(.*)$/u.exec(line)
    if (!m) continue
    const val = yamlScalar(m[2])
    if (typeof val === 'string' && val !== '') map[m[1]] = val
  }
  return map
}

/** 数一行里未配对的花括号净数量（忽略引号内的花括号）。 */
function countYamlBraces(text) {
  let quote = ''
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue }
      if (c === quote && (quote === "'" || text[i - 1] !== '\\')) quote = ''
      continue
    }
    if (c === "'" || c === '"') { quote = c; continue }
    if (c === '{') depth++
    else if (c === '}') depth--
  }
  return depth
}

/** 读第一个含 refs 内容的候选凭据文件，返回 { NAME: value }；读不到返回 {}。 */
export function readCredentialRefs() {
  for (const file of credentialFileCandidates()) {
    try {
      if (!existsSync(file)) continue
      const parsed = parseCredentialRefs(readFileSync(file, 'utf8'))
      if (Object.keys(parsed).length > 0) return parsed
    } catch { /* 试下一个候选 */ }
  }
  return {}
}

/**
 * 已知供应商在凭据文件 / 环境变量中的专有 key 名，与供应商自带的
 * keyEnv / keyNames 互补。原先这张表只存在于 picker.mjs 且从未被引用，
 * 导致面板与运行时各用一套名字；现统一落在这里，两边共用。
 */
export const PROVIDER_KEY_ENV = {
  agnes: 'AGNES_API_KEY',
  tokenhub: 'TOKENHUB_API_KEY',
  'ark-image': 'CUSTOM_ARK_CN_BEIJING_VOLCES_API_KEY',
  pollinations: '',
  workbuddy: '',
  trae: '',
  qwen: 'CUSTOM_MAAS_QIANWENAIAPI_API_KEY',
  'qwen-mm': 'DASHSCOPE_API_KEY',
  doubao: 'CUSTOM_ARK_CN_BEIJING_VOLCES_API_KEY',
}

/**
 * 某供应商取 key 时要尝试的名字全集（有序、去重）：
 *   1. 供应商声明的 keyEnv / keyNames
 *   2. PROVIDER_KEY_ENV 专有表（qwen-* 另补 'qwen' 通道名，与设置页口径一致）
 *   3. 以上皆无时，按供应商 key 推测的常见写法（<KEY>_API_KEY / <KEY> / <KEY>_KEY）
 */
export function keyNamesForVendor(vendor) {
  const names = []
  const push = (n) => { if (typeof n === 'string' && n !== '' && !names.includes(n)) names.push(n) }
  if (typeof vendor?.keyEnv === 'string') push(vendor.keyEnv)
  for (const n of vendor?.keyNames || []) push(n)
  push(PROVIDER_KEY_ENV[vendor?.key])
  if (typeof vendor?.key === 'string' && vendor.key.startsWith('qwen')) push(PROVIDER_KEY_ENV.qwen)
  if (names.length === 0 && vendor?.key) {
    const up = String(vendor.key).toUpperCase().replace(/[^A-Z0-9]/gu, '_')
    push(`${up}_API_KEY`)
    push(up)
    push(`${up}_KEY`)
  }
  return names
}

// ---------------------------------------------------------------------------
// WorkBuddy（混元生图）桥接
//
// 「画师」要让用户直接在这里看到 WorkBuddy 的生图模型，并按官方接口自动更新，
// 而不是依赖桥接插件自带的、可能过时的模型清单。数据源：
//   1) token：从 WorkBuddy 插件写入的 vault 读取（~/.dsh/workbuddy-vault/{cn,global}/*.json）
//   2) 模型：官方 GET https://copilot.tencent.com/v3/config，取 tags 含
//      text-to-image / image-to-image 的模型（如 hunyuan-image-v3.0-art）。
// 生成走 /v2/images/generations，见 index.js 的 kind 'workbuddy' 分支。
// ---------------------------------------------------------------------------
const WORKBUDDY_REGIONS = ['cn', 'global']
const WORKBUDDY_BASE = { cn: 'https://copilot.tencent.com', global: 'https://www.workbuddy.ai' }

function workbuddyVaultDir() { return join(DSH_DIR, 'workbuddy-vault') }

/** 读取已登录的 WorkBuddy 凭据（优先国内区）。返回 { token, domain, uid, region } 或 undefined。 */
export function workbuddyCredential() {
  for (const region of WORKBUDDY_REGIONS) {
    const dir = join(workbuddyVaultDir(), region)
    if (!existsSync(dir)) continue
    let files = []
    try { files = readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { continue }
    for (const f of files) {
      try {
        const j = JSON.parse(readFileSync(join(dir, f), 'utf8'))
        const token = j?.auth?.accessToken
        if (typeof token === 'string' && token.trim()) {
          return { token: token.trim(), domain: j?.auth?.domain || '', uid: j?.account?.uid || '', region }
        }
      } catch { /* 跳过损坏文件 */ }
    }
  }
  return undefined
}

/**
 * 读取官方 /v3/config，列出可用的生图模型。
 * 返回 { ok, models:[{id,name,tags}], region } 或 { ok:false, reason, models:[] }。
 */
export async function fetchWorkbuddyImageModels(signal) {
  const cred = workbuddyCredential()
  if (cred === undefined) return { ok: false, reason: '未找到 WorkBuddy 登录凭据（先在插件里登录）', models: [] }
  const base = WORKBUDDY_BASE[cred.region] || WORKBUDDY_BASE.cn
  const headers = {
    authorization: `Bearer ${cred.token}`,
    accept: 'application/json',
    'user-agent': 'WorkBuddy/5.36.1',
    'x-product': 'WorkBuddy',
  }
  if (cred.uid) headers['x-user-id'] = cred.uid
  if (cred.domain) headers['x-domain'] = cred.domain
  try {
    const r = await fetch(`${base}/v3/config`, { headers, signal: signal ?? AbortSignal.timeout(20_000) })
    if (!r.ok) return { ok: false, reason: `官方目录 HTTP ${r.status}`, models: [] }
    const j = JSON.parse(await r.text())
    const data = j?.data && typeof j.data === 'object' ? j.data : j
    const list = Array.isArray(data?.models) ? data.models : []
    const models = []
    // 返回官方目录里的全部条目（含视频），由调用方按 tags 自行筛选：
    // 早先在这里就把非生图条目滤掉，导致画师永远看不到视频模型。
    for (const m of list) {
      const tags = Array.isArray(m?.tags) ? m.tags.filter((t) => typeof t === 'string') : []
      if (typeof m?.id === 'string' && m.id) {
        const row = { id: m.id, name: m.name || m.id, tags }
        // videoGeneration 是视频模型的能力声明（参考素材上限、首尾帧支持、
        // 混用规则等），原样带回给 generate_video 做提交前校验；这里只搬运、
        // 不解释，与桥接 selectMediaModels 的处理一致。
        if (m.videoGeneration && typeof m.videoGeneration === 'object') row.videoGeneration = m.videoGeneration
        models.push(row)
      }
    }
    return { ok: true, models, region: cred.region }
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e), models: [] }
  }
}

/** 画师自带的 WorkBuddy 供应商预设。token 在运行时由 resolveKey 从 vault 取。 */
export const WORKBUDDY_VENDOR = {
  key: 'workbuddy', name: 'WorkBuddy · 混元生图（官方接口）', kind: 'workbuddy',
  baseUrl: 'https://copilot.tencent.com', endpoint: 'https://copilot.tencent.com/v2/images/generations',
  modelsUrl: '', model: 'hunyuan-image-v3.0-art',
  models: ['hunyuan-image-v3.0-art', 'hunyuan-image-alpha'],
  sizeSep: 'x', free: false, keyEnv: '', apiKey: '',
  id: 'preset-workbuddy', enabled: true, order: 1,
  note: '桥接 WorkBuddy 官方 /v3/config 目录，token 取自 WorkBuddy 插件 vault；模型自动更新。',
}

/** 若列表里没有 workbuddy 条目，注入画师自带的预设（不写盘，仅在读时合并）。 */
function withWorkbuddy(list) {
  if (!Array.isArray(list) || list.length === 0) return list
  const hit = list.find((v) => v && v.key === 'workbuddy')
  // 已写进文件的条目只保留用户的启停/排序，其余字段永远以预设为准，
  // 否则模型清单会停在写入那天，跟不上官方目录。
  if (hit) {
    return list.map((v) => (v && v.key === 'workbuddy'
      ? { ...WORKBUDDY_VENDOR, enabled: v.enabled !== false, order: Number.isFinite(v.order) ? v.order : WORKBUDDY_VENDOR.order }
      : v))
  }
  return [{ ...WORKBUDDY_VENDOR }, ...list]
}

// ---------------------------------------------------------------------------
// Trae（Seedream 5）桥接
//
// 与 WorkBuddy 同一形态：Trae 也是「插件登录 + 账号积分」的通道，画师应当把它
// 当成一个普通供应商，由 generate_image 统一驱动，而不是让面板插入一条
// 「直接用 trae_draw_image」的指令绕开画师自己的参数与输出方式。
//   1) token：Trae 插件把登录态镜像到 ~/.dsh/.trae-auth.<region>.json
//   2) 端点：/api/ide/v1/tool_text_to_image（同步出图）+ /api/ide/v1/get_resource_url（换签名地址）
//      base 走 chat 网关：cn=trae-api-cn.mchost.guru，ai=coresg-normal.trae.ai
// 生成见 index.js 的 kind 'trae' 分支。
// ---------------------------------------------------------------------------
const TRAE_REGIONS = ['cn', 'ai']
const TRAE_IMAGE_BASE = { cn: 'https://trae-api-cn.mchost.guru', ai: 'https://coresg-normal.trae.ai' }
/** 上游为图像工具固定的模型 id；请求体里没有 model 字段，服务端自选。 */
export const TRAE_IMAGE_MODEL = 'seedream_5'
export const TRAE_APP_ID = '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8'

export function traeImageBase(region) {
  return TRAE_IMAGE_BASE[region] || TRAE_IMAGE_BASE.cn
}

/**
 * Trae 生图与换签名的公共请求头。
 *
 * 只带鉴权与产品标识就够：活体实测 2026-12-08 用这套头调
 * /api/ide/v1/get_resource_url 得 HTTP 200、调 tool_text_to_image 得业务码
 * （4001 prompt is empty），说明上游不校验机器/设备身份头。因此这里不伪造
 * x-machine-id / x-device-id，只发真实持有的 token。
 */
export function traeHeadersOf(cred) {
  return {
    'content-type': 'application/json', accept: 'application/json',
    authorization: `Cloud-IDE-JWT ${cred.token}`, 'x-ide-token': cred.token,
    'x-app-id': TRAE_APP_ID, 'x-plugin-channel': 'icube-ai', 'request-traffic-type': 'prod',
    'user-agent': 'Trae/unknown',
  }
}

/** 读取已登录的 Trae 凭据（优先国内区）。返回 { token, region, account, expiresAtMs } 或 undefined。 */
export function traeCredential() {
  for (const region of TRAE_REGIONS) {
    const file = join(DSH_DIR, `.trae-auth.${region}.json`)
    if (!existsSync(file)) continue
    let list = []
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      list = Array.isArray(j?.credentials) ? j.credentials : []
    } catch { continue }
    const usable = list.filter((c) => c && typeof c.accessToken === 'string' && c.accessToken.trim() !== '')
    if (usable.length === 0) continue
    // 优先未过期的；全都过期也仍交出去——refresh 由 Trae 插件负责，画师只读不写。
    const fresh = usable.find((c) => !(Number(c.expiresAtMs) > 0) || Number(c.expiresAtMs) > Date.now())
    const c = fresh || usable[0]
    return {
      token: c.accessToken.trim(),
      region,
      account: typeof c.accountName === 'string' ? c.accountName : '',
      expiresAtMs: Number(c.expiresAtMs) || 0,
      expired: Number(c.expiresAtMs) > 0 && Number(c.expiresAtMs) <= Date.now(),
    }
  }
  return undefined
}

/** 画师自带的 Trae 供应商预设。token 在运行时由 resolveKey 从 trae-auth 文件取。 */
export const TRAE_VENDOR = {
  key: 'trae', name: 'Trae · Seedream 5（账号积分）', kind: 'trae',
  baseUrl: TRAE_IMAGE_BASE.cn,
  endpoint: `${TRAE_IMAGE_BASE.cn}/api/ide/v1/tool_text_to_image`,
  modelsUrl: '', model: TRAE_IMAGE_MODEL, models: [TRAE_IMAGE_MODEL],
  sizeSep: 'x', free: false, keyEnv: '', apiKey: '', supportsImage: false,
  id: 'preset-trae', enabled: true, order: 2,
  note: '桥接 Trae 客户端生图端点 tool_text_to_image；token 取 ~/.dsh/.trae-auth.<region>.json，尺寸下限 3686400 像素。',
}

/** 若列表里没有 trae 条目，注入画师自带的预设（不写盘，仅在读时合并）。 */
function withTrae(list) {
  if (!Array.isArray(list) || list.length === 0) return list
  const hit = list.find((v) => v && v.key === 'trae')
  if (hit) {
    return list.map((v) => (v && v.key === 'trae'
      ? { ...TRAE_VENDOR, enabled: v.enabled !== false, order: Number.isFinite(v.order) ? v.order : TRAE_VENDOR.order }
      : v))
  }
  const at = list.findIndex((v) => v && v.key === 'workbuddy')
  if (at < 0) return [{ ...TRAE_VENDOR }, ...list]
  return [...list.slice(0, at + 1), { ...TRAE_VENDOR }, ...list.slice(at + 1)]
}

/**
 * 丢掉宿主池里已经不存在的 pool-* 条目。
 * 池条目可能因用户在面板上启停/排序而被写进文件，宿主那边删掉供应商后
 * 必须跟着消失，不能留在面板上指向一个不存在的网关。
 */
function prunePool(list, pool) {
  if (!Array.isArray(list)) return list
  const alive = new Set((pool || []).map((v) => v?.key).filter(Boolean))
  return list.filter((v) => !String(v?.key || '').startsWith('pool-') || alive.has(v.key))
}

/** 预设供应商库，可在设置页修改字段后另存为自定义。kind 决定请求形态。 */
export const PRESETS = [
  {
    key: 'qwen-mm', name: '通义千问/万相 · 多模态（画质好，无画面水印）', kind: 'mm',
    baseUrl: 'https://maas.qianwenaiapi.com',
    endpoint: '/api/v1/services/aigc/multimodal-generation/generation',
    modelsUrl: '/compatible-mode/v1/models',
    model: 'wan2.7-image-pro', sizeSep: '*', free: false,
    keyEnv: 'DASHSCOPE_API_KEY',
    note: '同步返回图片 URL，支持 watermark:false。总像素须不小于 589824（默认 768x1152）。qwen-image 系列需单独购买额度，未开通时返回 403 Unpurchased；开通后可改回 qwen-image-3.0-pro。',
  },
  {
    key: 'qwen-wanx', name: '通义万相 wanx2.1 · 异步兜底', kind: 'wanx',
    baseUrl: 'https://dashscope.aliyuncs.com',
    endpoint: '/api/v1/services/aigc/text2image/image-synthesis',
    modelsUrl: '/compatible-mode/v1/models',
    model: 'wanx2.1-t2i-turbo', sizeSep: '*', free: false,
    keyEnv: 'DASHSCOPE_API_KEY',
    note: '老异步任务接口，提交后轮询 /api/v1/tasks/<id>。',
  },
  {
    key: 'doubao', name: '火山方舟 Seedream', kind: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com',
    endpoint: '/api/v3/images/generations',
    modelsUrl: '', model: 'doubao-seedream-5-0-pro-260628', sizeSep: 'x', free: false,
    keyEnv: 'ARK_API_KEY',
    note: 'OpenAI 兼容 /images/generations，需 ARK key 与余额。',
  },
  {
    key: 'qwen-oai', name: '通义 · OpenAI 兼容 /images/generations', kind: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com',
    endpoint: '/compatible-mode/v1/images/generations',
    modelsUrl: '/compatible-mode/v1/models',
    model: 'wan2.7-image-pro', sizeSep: 'x', free: false,
    keyEnv: 'DASHSCOPE_API_KEY',
    note: '部分网关此路径对图模型返回 url error，测试按钮会直接告诉你。',
  },
  {
    key: 'pollinations', name: 'Pollinations · 免费兜底（无 key，画质一般）', kind: 'pollinations',
    baseUrl: 'https://image.pollinations.ai', endpoint: '/prompt/',
    modelsUrl: '', model: 'flux', sizeSep: 'x', free: true,
    keyEnv: '', note: '免费、无画面水印、1 张/45 秒限流；仅建议兜底。',
  },
  {
    key: 'openai', name: 'OpenAI / 任意兼容网关 · 自定义', kind: 'openai',
    baseUrl: 'https://api.openai.com',
    endpoint: '/v1/images/generations', modelsUrl: '/v1/models',
    model: 'gpt-image-1', sizeSep: 'x', free: false,
    keyEnv: 'OPENAI_API_KEY', note: '标准 OpenAI 风格，可改 baseUrl 接中转站。',
  },
  {
    key: 'local-sd', name: '本地 SD / ComfyUI（免 key）', kind: 'openai',
    baseUrl: 'http://127.0.0.1:7860',
    endpoint: '/v1/images/generations', modelsUrl: '',
    model: 'flux', sizeSep: 'x', free: true,
    keyEnv: '', note: '本机部署，需服务端开着；无 GPU 环境用不了。',
  },
]

/**
 * 由生图端点推导同一网关的 /models 地址，保留 API 版本段。
 *
 * baseUrl 通常只到站点根域，真实 API 位于版本前缀之下，
 * 因此不能直接在 baseUrl 后拼接 /models：
 *   https://ark.cn-beijing.volces.com/models        返回 404
 *   https://ark.cn-beijing.volces.com/api/v3/models 返回 200
 * 路径错误产生的 404 与「网关不支持 /models」的 404 无法区分，
 * 会使探测结果失真。
 *
 * 规则：去掉末尾资源段（/images/generations、/generations、/prompt、/tasks、
 * /image-synthesis），剩余路径须以 /v1 或 /api/v<N> 结尾，否则返回 undefined
 * 交由调用方使用静态表。
 */
export function modelsUrlFromEndpoint(endpoint, baseUrl) {
  try {
    let raw = String(endpoint || '').trim()
    // endpoint 可能是相对路径（如 doubao 的 /api/v3/images/generations），
    // 直接传入 new URL() 会抛错，导致无法推导。有 baseUrl 时先拼成绝对地址。
    if (raw !== '' && !/^https?:\/\//iu.test(raw) && typeof baseUrl === 'string' && /^https?:\/\//iu.test(baseUrl)) {
      raw = `${baseUrl.replace(/\/+$/u, '')}${raw.startsWith('/') ? '' : '/'}${raw}`
    }
    const u = new URL(raw)
    if (!/^https?:$/iu.test(u.protocol)) return undefined
    let path = u.pathname.replace(/\/+$/u, '')
    path = path.replace(/\/(images\/generations|generations|prompt|tasks|image-synthesis)$/iu, '')
    path = path.replace(/\/+$/u, '')
    if (!/(\/v1|\/api\/v\d+)$/iu.test(path)) return undefined
    return `${u.origin}${path}/models`
  } catch {
    return undefined
  }
}

/** 默认有序列表，顺序即优先顺序，免费源排在末尾。 */
export function defaultVendors() {
  return ['qwen-mm', 'qwen-wanx', 'doubao', 'pollinations'].map((key, i) => {
    const p = PRESETS.find((x) => x.key === key)
    return { ...p, id: `preset-${key}`, enabled: true, order: i, apiKey: '' }
  })
}

/**
 * 为每个供应商补齐稳定唯一的 id。
 *
 * 面板的停用 / 启用、排序、编辑三项操作均以 id 定位目标，
 * 而配置中手写的条目（agnes、pool-* 等）可能没有 id 字段，
 * 此时动作参数中的 id 为 undefined，会同时命中所有缺 id 的供应商。
 * id 由 key 派生（key 本身唯一），已有 id 的条目保持不变。
 */
export function ensureVendorIds(list) {
  if (!Array.isArray(list)) return []
  return list.map((v) => {
    if (v === null || typeof v !== 'object') return v
    if (typeof v.id === 'string' && v.id !== '') return v
    const key = typeof v.key === 'string' && v.key !== '' ? v.key : 'vendor'
    return { ...v, id: `v-${key}` }
  })
}

/** 读取列表，文件不存在或损坏时回退默认值。含 key 的字段原样返回，仅供本机回环接口使用。 */
export async function loadVendors() {
  let fileList = []
  try {
    const j = JSON.parse(await readFile(VENDOR_FILE, 'utf8'))
    if (Array.isArray(j.vendors) && j.vendors.length) fileList = ensureVendorIds(j.vendors)
  } catch { /* 首次/损坏 */ }
  if (fileList.length === 0) fileList = defaultVendors()
  const pool = await readHostPool()
  const base = poolTrusted() ? prunePool(fileList, pool) : fileList
  return withTrae(withWorkbuddy(mergeHostPool(base, pool)))
}

// 宿主池自动同步
//
// 读取 profiles/*/cordis.patch.yml 中 llm-pi-ai.config.providers 的配置，
// 把带图模型的 provider 转换成 pool-* 供应商，在运行时合并进列表而不写盘：
// 写盘会与网页设置页的编辑冲突，也会复制宿主的私密配置。

// 宿主 llm-pi-ai 配置只解析本机 YAML 的常用子集：缩进映射/数组、
// 行内数组/映射、单双引号与注释。这样无需给插件增加 YAML 运行时依赖。
function yamlPair(text) {
  let quote = '', depth = 0, compact
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue }
      if (c === quote && (quote === "'" || text[i - 1] !== '\\')) quote = ''
      continue
    }
    if (c === "'" || c === '"') { quote = c; continue }
    if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
    else if (c === ':' && depth === 0) {
      const key = text.slice(0, i).trim()
      const rest = text.slice(i + 1)
      if (i + 1 === text.length || /\s/u.test(text[i + 1])) return [key, rest.trim()]
      // 兼容「api:key」，但继续寻找标准冒号，避免截断 include:a:b: 这类键。
      if (!compact && /^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(key) && !rest.startsWith('//')) {
        compact = [key, rest.trim()]
      }
    }
  }
  return compact
}

function stripYamlComment(text) {
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue }
      if (c === quote && (quote === "'" || text[i - 1] !== '\\')) quote = ''
    } else if (c === "'" || c === '"') quote = c
    else if (c === '#' && (i === 0 || /\s/u.test(text[i - 1]))) return text.slice(0, i).trim()
  }
  return text.trim()
}

function splitYamlInline(text) {
  const out = []
  let start = 0, quote = '', depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue }
      if (c === quote && (quote === "'" || text[i - 1] !== '\\')) quote = ''
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1 }
  }
  out.push(text.slice(start).trim())
  return out.filter((s) => s !== '')
}

function yamlScalar(raw) {
  const text = stripYamlComment(String(raw ?? '').trim())
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/gu, "'")
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text) } catch { return text.slice(1, -1).replace(/\\"/gu, '"') }
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    return splitYamlInline(text.slice(1, -1)).map(yamlScalar)
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const obj = {}
    for (const item of splitYamlInline(text.slice(1, -1))) {
      const pair = yamlPair(item)
      if (pair) obj[String(yamlScalar(pair[0]))] = yamlScalar(pair[1])
    }
    return obj
  }
  if (/^(?:null|~)$/iu.test(text)) return null
  if (/^(?:true|false)$/iu.test(text)) return text.toLowerCase() === 'true'
  if (/^-?(?:\d+\.?\d*|\.\d+)$/u.test(text)) return Number(text)
  return text
}

export function parseYaml(yamlText) {
  const lines = String(yamlText).split(/\r?\n/u).flatMap((raw) => {
    const text = raw.replace(/\t/gu, '  ')
    if (!text.trim() || /^\s*#/u.test(text) || /^\s*(?:---|\.\.\.)\s*$/u.test(text)) return []
    return [{ indent: text.match(/^\s*/u)[0].length, text: text.trim() }]
  })
  let pos = 0
  const isItem = (line) => line.text === '-' || line.text.startsWith('- ')
  function parseBlock(indent) {
    const array = isItem(lines[pos])
    const result = array ? [] : {}
    // YAML 的标量可以折行：plain / quoted 标量的续行会以更深的缩进写在下一行
    // （cordis.patch.yml 里 dsh-connect-workbuddy 的 descriptionEn 就是这种写法）。
    // 续行属于上一条目的值，不是新节点。旧实现遇到缩进不匹配就直接结束整块，
    // 续行把上层调用一路打断，导致后面的 llm-pi-ai 配置整段丢失、宿主池读到 0 家。
    while (pos < lines.length) {
      if (lines[pos].indent > indent) { pos++; continue }
      if (lines[pos].indent !== indent || isItem(lines[pos]) !== array) break
      const line = lines[pos]
      if (!array) {
        const pair = yamlPair(line.text)
        if (!pair) { pos++; continue }
        const key = String(yamlScalar(pair[0]))
        pos++
        if (pair[1] !== '') result[key] = yamlScalar(pair[1])
        else if (pos < lines.length && lines[pos].indent > indent) {
          // 跨行流式映射 / 序列：值以 { 或 [ 开头并跨行闭合（宿主用 yaml 库写
          // .credentials.yaml 时 refs 段就是这种写法）。整块收齐后再按标量口径
          // 解析，否则整块会被当成一个字符串标量，refs 读出来不是对象。
          const head = lines[pos].text
          if (head.startsWith('{') || head.startsWith('[')) {
            // 从 head 这一行开始收，直到括号配平为止（head 也要计入配平）。
            const parts = []
            let depth = 0
            while (pos < lines.length) {
              const t = lines[pos].text
              pos++
              parts.push(t)
              depth += countYamlBraces(t)
              if (depth <= 0) break
            }
            result[key] = yamlScalar(parts.join(' '))
          } else {
            result[key] = parseBlock(lines[pos].indent)
          }
        } else result[key] = null
        continue
      }

      const rest = line.text === '-' ? '' : line.text.slice(2).trim()
      pos++
      if (rest === '') {
        result.push(pos < lines.length && lines[pos].indent > indent ? parseBlock(lines[pos].indent) : null)
        continue
      }
      const pair = yamlPair(rest)
      if (!pair) { result.push(yamlScalar(rest)); continue }

      // 「- id: x」是一个映射数组项；首项的嵌套值比映射字段再多一层。
      const item = {}
      const mapIndent = indent + 2
      if (pair[1] !== '') item[String(yamlScalar(pair[0]))] = yamlScalar(pair[1])
      else if (pos < lines.length && lines[pos].indent > mapIndent) item[String(yamlScalar(pair[0]))] = parseBlock(lines[pos].indent)
      else item[String(yamlScalar(pair[0]))] = null
      if (pos < lines.length && lines[pos].indent > indent) {
        const more = parseBlock(lines[pos].indent)
        if (more && typeof more === 'object' && !Array.isArray(more)) Object.assign(item, more)
      }
      result.push(item)
    }
    return result
  }
  return lines.length ? parseBlock(lines[0].indent) : undefined
}

function findLlmProviderSections(root) {
  const sections = []
  function visit(node, keyHint = '') {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const item of node) visit(item); return }
    const id = String(node.id || node.name || '')
    if (id === 'llm-pi-ai' || id === '@deepseek-ai/dsh-llm-pi-ai' || keyHint === 'llm-pi-ai') {
      const providers = node.config?.providers ?? node.providers
      if (providers !== undefined) sections.push(providers)
      return
    }
    for (const [key, value] of Object.entries(node)) visit(value, key)
  }
  visit(root)
  // 也接受直接传入 { providers: ... } 的夹具/嵌套配置。
  if (sections.length === 0 && root && !Array.isArray(root) && root.providers !== undefined) sections.push(root.providers)
  return sections
}

function hostModelEntries(raw) {
  if (raw === null || raw === undefined) return []
  if (Array.isArray(raw)) return raw.flatMap(hostModelEntries)
  if (typeof raw !== 'object') {
    const id = String(raw).trim()
    return id ? [{ id }] : []
  }
  if (raw.id !== undefined || raw.model !== undefined) return [raw]
  return Object.entries(raw).map(([id, value]) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value, id: value.id ?? id }
    return typeof value === 'string' ? { id, name: value } : { id }
  })
}

function normalizeLlmProvider(key, raw) {
  const p = typeof raw === 'string' ? { baseURL: raw } : raw
  if (!p || typeof p !== 'object' || Array.isArray(p)) return undefined
  const pkey = String(key || p.id || p.key || p.provider || p.name || '').trim()
  const baseURL = String(p.baseURL ?? p.baseUrl ?? p.base_url ?? '').trim()
  if (!pkey || !baseURL) return undefined
  return {
    key: pkey,
    displayName: String(p.displayName ?? p.display_name ?? p.label ?? pkey),
    baseURL,
    apiKeyEnv: String(p.apiKeyEnv ?? p.api_key_env ?? '').trim(),
    api: String(p.api ?? '').trim(),
    models: hostModelEntries(p.models),
  }
}

/** 从 cordis.patch.yml 中解析 llm-pi-ai 的 providers 映射或数组。 */
function readLlmProviders(yamlText) {
  const root = parseYaml(yamlText)
  const out = []
  for (const section of findLlmProviderSections(root)) {
    if (Array.isArray(section)) {
      for (const p of section) {
        const row = normalizeLlmProvider(p?.id ?? p?.key ?? p?.provider ?? p?.name, p)
        if (row) out.push(row)
      }
    } else if (section && typeof section === 'object') {
      for (const [key, p] of Object.entries(section)) {
        const row = normalizeLlmProvider(key, p)
        if (row) out.push(row)
      }
    }
  }
  return out
}

const HOST_IMAGE_RE = /(image|imagen|seedream|seed3d|flux|sdxl|sd3|stable-?diffusion|dall-?e|wan(x)?[\d.-]*|qwen-image|hunyuan-image|kolors|z-image|t2i|i2i|draw|cogview)/iu
const HOST_VIDEO_RE = /(video|seedance|minimax.?h3|hailuo|kling|veo\b|sora|t2v|i2v)/iu
const HOST_NON_GENERATIVE_RE = /(embedding|rerank|\bocr\b|image[-_ ]?(?:understanding|analysis|input)|vision[-_ ]?(?:language|understanding))/iu

function flattenMetadata(value, out = []) {
  if (Array.isArray(value)) for (const item of value) flattenMetadata(item, out)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) flattenMetadata(item, out)
  else if (typeof value === 'string' || typeof value === 'number') out.push(String(value))
  return out
}

/** 1=图片，2=视频；元数据优先，名称只作补充。 */
function hostModelKind(model) {
  if (!model || typeof model !== 'object') return 0
  const id = String(model.id ?? model.model ?? '').trim()
  if (!id) return 0
  const modalities = model.modalities ?? model.modality ?? model.output_modalities
  const outputModalities = modalities && typeof modalities === 'object' && !Array.isArray(modalities)
    ? (modalities.output ?? modalities.outputs ?? modalities.output_modalities ?? modalities)
    : modalities
  const metadata = flattenMetadata([
    model.tags, model.domain, model.domains, outputModalities,
  ]).join(' ')
  if (metadata && !HOST_NON_GENERATIVE_RE.test(metadata)) {
    // image-to-video 同时含 image/video，必须优先判为视频。
    if (HOST_VIDEO_RE.test(metadata)) return 2
    if (HOST_IMAGE_RE.test(metadata)) return 1
  }
  const label = `${id} ${typeof model.name === 'string' ? model.name : ''}`
  if (HOST_NON_GENERATIVE_RE.test(label)) return 0
  if (HOST_VIDEO_RE.test(label)) return 2
  if (HOST_IMAGE_RE.test(label)) return 1
  return 0
}

function hostBaseUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim())
    if (!/^https?:$/u.test(u.protocol)) return ''
    // 宿主地址中的 userinfo/query 可能带凭据，不复制进画师配置。
    u.username = ''; u.password = ''; u.search = ''; u.hash = ''
    return u.toString().replace(/\/+$/u, '')
  } catch { return '' }
}

export function readHostCredentials(home) {
  const creds = Object.create(null)
  try {
    const cf = join(home, '.credentials.yaml')
    if (!existsSync(cf)) return creds
    const refs = parseYaml(readFileSync(cf, 'utf8'))?.refs
    if (refs && typeof refs === 'object' && !Array.isArray(refs)) {
      for (const [key, value] of Object.entries(refs)) {
        if (typeof value === 'string' || typeof value === 'number') creds[key] = String(value)
      }
    }
  } catch { /* 没有凭据文件或格式不受支持 */ }
  return creds
}

/** 汇总所有 profile；web 优先，同 key 的 provider 由先出现者胜出。 */
async function readHostPoolOnce() {
  // 先置 false：中途任何早退都不能沿用上一次的 true。
  hostPoolLastOk = false
  const home = process.env.DSH_HOME || DSH_DIR
  const profilesDir = join(home, 'profiles')
  let files = []
  try {
    files = readdirSync(profilesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(profilesDir, d.name, 'cordis.patch.yml'))
      .filter((f) => existsSync(f))
  } catch { return [] }
  files.sort((a, b) => (a.includes('/web/') ? -1 : b.includes('/web/') ? 1 : a.localeCompare(b)))
  const creds = readHostCredentials(home)
  const jobs = []
  // 「读到了宿主的 llm-pi-ai.providers」才算可信快照；解析失败/文件缺失时置 false，
  // 上层据此决定不要按空池剪掉已保存的 pool-* 供应商。
  let configFound = false
  for (const file of files) {
    let providers = []
    try { providers = readLlmProviders(readFileSync(file, 'utf8')) } catch { continue }
    if (providers.length > 0) configFound = true
    for (const p of providers) jobs.push(p)
  }
  hostPoolLastOk = configFound

  const resolved = await Promise.all(jobs.map(async (p) => {
    // WorkBuddy / Trae 已有各自的专用目录和工具桥，不转成通用 pool 通道。
    if (/(?:^|[-_])(?:workbuddy|trae)(?:$|[-_])/iu.test(p.key)) return undefined
    const base = hostBaseUrl(p.baseURL)
    if (!base) return undefined
    const declared = p.models || []
    let live = []
    const key = p.apiKeyEnv ? String(process.env[p.apiKeyEnv] || creds[p.apiKeyEnv] || '').trim() : ''
    if (key) {
      const modelsUrl = /\/models$/iu.test(base) ? base : `${base}/models`
      try {
        const r = await fetch(modelsUrl, {
          method: 'GET',
          headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        })
        if (r.ok) {
          const j = await r.json()
          const payload = Array.isArray(j) ? j
            : (Array.isArray(j?.data) ? j.data : (Array.isArray(j?.models) ? j.models : j?.data?.models))
          live = hostModelEntries(payload)
        }
      } catch { /* 拉不到就使用声明模型 */ }
    }

    const picked = new Map()
    for (const m of [...live, ...declared]) {
      const id = String(m?.id ?? m?.model ?? '').trim()
      const kind = hostModelKind(m)
      if (!id || !kind || picked.has(id)) continue
      picked.set(id, { id, kind })
    }
    // 图片优先，视频保留在同一清单供 generate_video / picker 使用；同组顺序稳定。
    const entries = [...picked.values()].sort((a, b) => (a.kind === 2 ? 1 : 0) - (b.kind === 2 ? 1 : 0))
    const models = entries.map((m) => m.id)
    if (models.length === 0) return undefined
    // 显式分出视频清单：generate_video 只认 v.videos 与按名字能认出的模型，
    // 不写这里会让「元数据标为视频、名字看不出来」的模型在工具侧消失。
    const videos = entries.filter((m) => m.kind === 2).map((m) => m.id)
    const modelsUrl = /\/models$/iu.test(base) ? base : `${base}/models`
    // TokenHub 系走异步任务接口；其余 pool-* 保持 OpenAI 兼容判断。
    const isGenTask = /tokenhub|token-hub/iu.test(`${p.key} ${base} ${p.api}`)
    return {
      key: `pool-${p.key}`,
      id: `v-pool-${p.key}`,
      name: `${p.displayName || p.key} · 宿主池`,
      kind: isGenTask ? 'gen-task' : 'openai',
      baseUrl: base,
      endpoint: isGenTask ? `${base.replace(/\/v1\/?$/u, '')}/generation/tasks` : `${base}/images/generations`,
      modelsUrl,
      model: models[0],
      models,
      ...(videos.length ? { videos } : {}),
      sizeSep: 'x',
      free: false,
      keyEnv: p.apiKeyEnv,
      enabled: true,
      order: 900,
      note: `由宿主 llm-pi-ai 供应商 ${p.key} 自动同步（${models.length} 个图像/视频模型）`,
    }
  }))

  const byKey = new Map()
  for (const vendor of resolved) if (vendor && !byKey.has(vendor.key)) byKey.set(vendor.key, vendor)
  return [...byKey.values()]
}

let hostPoolCache = { at: 0, list: [], ok: false }
// 最近一次 readHostPoolOnce 是否真的读到了宿主配置（解析成功且不空）。
let hostPoolLastOk = false
let hostPoolInFlight = null
const HOST_POOL_TTL = 30_000
/** 读取宿主池，带 30 秒缓存并合并并发请求，不抛出异常。 */
export async function readHostPool() {
  const now = Date.now()
  if (hostPoolCache.at > 0 && now - hostPoolCache.at < HOST_POOL_TTL) return hostPoolCache.list
  if (hostPoolInFlight !== null) return hostPoolInFlight
  hostPoolInFlight = (async () => {
    let list = []
    let ok = false
    try { list = await readHostPoolOnce(); ok = hostPoolLastOk } catch { list = [] }
    hostPoolCache = { at: Date.now(), list, ok }
    return list
  })()
  try { return await hostPoolInFlight } finally { hostPoolInFlight = null }
}

/** 宿主池快照是否可信：宿主配置读到了，才允许按池子删掉 pool-* 供应商。 */
function poolTrusted() {
  return hostPoolCache.ok === true
}

/** 面板/日志用的宿主池状态（不触发网络请求）。 */
export function hostPoolState() {
  return {
    ok: hostPoolCache.ok === true,
    count: Array.isArray(hostPoolCache.list) ? hostPoolCache.list.length : 0,
    keys: Array.isArray(hostPoolCache.list) ? hostPoolCache.list.map((v) => v?.key).filter(Boolean) : [],
    at: hostPoolCache.at,
  }
}

const hostOf = (u) => { try { return new URL(String(u || '')).host } catch { return '' } }

/**
 * 合并文件中的供应商与宿主池。
 * - 文件中的条目优先，保留用户在设置页的修改
 * - 同一 host 已被非 pool 供应商使用时跳过，避免重复
 */
function mergeHostPool(fileVendors, pool) {
  if (!Array.isArray(pool) || pool.length === 0) return fileVendors
  const byKey = new Map((fileVendors || []).map((v) => [v?.key, v]))
  const takenHosts = new Set(
    (fileVendors || [])
      .filter((v) => v && v.enabled !== false && !String(v.key || '').startsWith('pool-'))
      .map((v) => hostOf(v.baseUrl || v.endpoint))
      .filter(Boolean),
  )
  for (const h of pool) {
    const host = hostOf(h.baseUrl)
    const existing = byKey.get(h.key)
    if ((existing && !String(existing.key || '').startsWith('pool-')) || takenHosts.has(host)) continue
    // 同一 host 的旧池条目（包括已写进文件的池条目）让位给 web 优先的新快照，
    // 但用户在这家池供应商上做的启停/排序要保留，不能被每次刷新重置。
    for (const [key, value] of byKey) {
      if (String(key).startsWith('pool-') && hostOf(value?.baseUrl) === host) byKey.delete(key)
    }
    const kept = existing && String(existing.key || '').startsWith('pool-')
      ? {
        enabled: existing.enabled !== false,
        order: Number.isFinite(existing.order) ? existing.order : undefined,
      }
      : undefined
    const merged = kept
      ? { ...h, enabled: kept.enabled, ...(kept.order === undefined ? {} : { order: kept.order }) }
      : h
    byKey.set(h.key, merged)
    takenHosts.add(host)
  }
  return [...byKey.values()]
}

export const __test = { mergeHostPool }

/** 同步读取列表（含宿主池），供引擎首帧使用。 */
export function loadVendorsSync() {
  let fileList = []
  try {
    const j = JSON.parse(readFileSync(VENDOR_FILE, 'utf8'))
    if (Array.isArray(j.vendors) && j.vendors.length) fileList = ensureVendorIds(j.vendors)
  } catch { /* 首次/损坏 → 走默认 */ }
  if (fileList.length === 0) fileList = defaultVendors()
  // 同步版本不发起网络请求，只合并已预热的宿主池缓存（由 apply() 中的异步版本预热）。
  const pool = hostPoolCache.list
  const base = poolTrusted() ? prunePool(fileList, pool) : fileList
  return withTrae(withWorkbuddy(mergeHostPool(base, pool)))
}



let vendorWriteQueue = Promise.resolve()
let vendorTempSeq = 0

function enqueueVendorWrite(operation) {
  const result = vendorWriteQueue.then(operation)
  // 前一次失败只拒绝自己的调用，不阻塞后续写入。
  vendorWriteQueue = result.catch(() => {})
  return result
}

async function readStoredVendors() {
  try {
    const j = JSON.parse(await readFile(VENDOR_FILE, 'utf8'))
    if (Array.isArray(j.vendors) && j.vendors.length) return ensureVendorIds(j.vendors)
  } catch { /* 首次/损坏 → 从默认列表开始 */ }
  return defaultVendors()
}

async function writeVendorsAtomic(vendors) {
  const withIds = ensureVendorIds(vendors)
  const dir = dirname(VENDOR_FILE)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, `.${basename(VENDOR_FILE)}.${process.pid}.${Date.now()}.${++vendorTempSeq}.tmp`)
  let handle
  try {
    handle = await open(temp, 'wx', 0o600)
    await handle.writeFile(JSON.stringify({ version: 1, updatedAt: Date.now(), vendors: withIds }, null, 2) + '\n', 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temp, VENDOR_FILE)
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw error
  }
  return withIds
}

export async function saveVendors(vendors) {
  return enqueueVendorWrite(() => writeVendorsAtomic(vendors))
}

/**
 * 在同进程写入队列中完成「读取磁盘原列表 → 修改 → 原子写入」。
 * mutator 可原地修改并返回 undefined，也可（异步）返回一个新数组。
 * 不合并宿主池或 WorkBuddy 预设，避免把运行时条目/凭据带入磁盘。
 */
export async function mutateVendors(mutator) {
  if (typeof mutator !== 'function') throw new TypeError('mutator 必须是函数')
  return enqueueVendorWrite(async () => {
    const current = await readStoredVendors()
    const draft = current.map((v) => v && typeof v === 'object' ? { ...v } : v)
    const next = await mutator(draft)
    if (next !== undefined && !Array.isArray(next)) throw new TypeError('mutator 必须返回数组或 undefined')
    return writeVendorsAtomic(next === undefined ? draft : next)
  })
}

/** 归一化单条供应商配置：拼接完整 URL 并校验 http(s)，返回 { ok, vendor?, error? }。 */
export function normalizeVendor(v) {
  const base = String(v.baseUrl || '').trim().replace(/\/+$/u, '')
  const ep = String(v.endpoint || '').trim()
  let endpoint = ''
  if (/^https?:\/\//iu.test(ep)) endpoint = ep
  else if (/^https?:\/\//iu.test(base)) endpoint = base + (ep.startsWith('/') ? ep : '/' + ep)
  else return { ok: false, error: 'baseUrl 必须是 http(s) 完整地址' }
  let modelsUrl = ''
  if (v.modelsUrl) {
    const m = String(v.modelsUrl).trim()
    modelsUrl = /^https?:\/\//iu.test(m) ? m : base + (m.startsWith('/') ? m : '/' + m)
  }
  try { const u = new URL(endpoint); if (!/^https?:$/u.test(u.protocol)) return { ok: false, error: '仅支持 http(s)' } }
  catch { return { ok: false, error: 'endpoint 拼出来不是合法 URL' } }
  return { ok: true, vendor: {
    key: String(v.key || 'custom').trim() || 'custom',
    name: String(v.name || v.key || '自定义').trim(),
    kind: ['mm', 'wanx', 'openai', 'gen-task', 'pollinations', 'workbuddy', 'trae'].includes(v.kind) ? v.kind : 'openai',
    baseUrl: base, endpoint, modelsUrl,
    model: String(v.model || '').trim(), sizeSep: v.sizeSep || 'x',
    // 用户在「获取模型」中勾选的模型清单。未勾选时保留空数组，
    // declaredModelsOf 会退回单个 model。
    models: Array.isArray(v.models)
      ? v.models.filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
      : [],
    // 宿主元数据分出来的视频模型：名字看不出来时 generate_video 只认这份清单。
    ...(Array.isArray(v.videos) && v.videos.length
      ? { videos: v.videos.filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) }
      : {}),
    free: v.free === true, keyEnv: String(v.keyEnv || '').trim(),
    // 是否发送 watermark 参数：未设置时按通道判断（见 enhance.buildRequest）
    ...(v.sendWatermark === true || v.sendWatermark === false ? { sendWatermark: v.sendWatermark } : {}),
    // 是否支持图生图（image 入参）：未设置时按通道与模型名推断（见 enhance.supportsImage）
    ...(v.supportsImage === true || v.supportsImage === false ? { supportsImage: v.supportsImage } : {}),
    apiKey: String(v.apiKey || '').trim(),
    id: String(v.id || `custom-${Date.now()}`).trim(),
    enabled: v.enabled !== false, order: Number.isInteger(v.order) ? v.order : 0,
    note: String(v.note || '').trim(),
    // 清晰度上限（最长边像素）：0/空 = 按通道默认；给 4K 之类留出空间。
    ...(Number(v.maxEdge) > 0 ? { maxEdge: Math.round(Number(v.maxEdge)) } : {}),
  } }
}

const keyOf = (v) => v.apiKey || (v.keyEnv ? (process.env[v.keyEnv] || readHostCredentials(DSH_DIR)[v.keyEnv] || '') : '')

/** 测试单条供应商：在不产生积分消耗的前提下验证 URL、key 与模型可用性。
 *  返回 { ok, steps: [{ label, status, detail }], hint }，供设置页逐条展示。 */
export async function testVendor(v, { deep = false } = {}) {
  const norm = normalizeVendor(v)
  if (!norm.ok) return { ok: false, steps: [{ label: '参数校验', status: 'fail', detail: norm.error }] }
  const V = norm.vendor
  const steps = []
  const push = (label, status, detail) => steps.push({ label, status, detail: String(detail || '').slice(0, 200) })
  if (V.kind === 'workbuddy' || V.key === 'workbuddy') {
    const cred = workbuddyCredential()
    if (!cred) return { ok: false, steps: [{ label: 'WorkBuddy 登录', status: 'fail', detail: 'vault 中没有可用 token' }], hint: '先在 WorkBuddy 插件登录' }
    push('WorkBuddy 登录', 'ok', `已读取 ${cred.region} 区凭据`)
    const found = await fetchWorkbuddyImageModels(AbortSignal.timeout(15_000))
    push('官方模型目录', found.ok ? 'ok' : 'fail', found.ok ? `${found.models.length} 个图像/视频模型` : found.reason)
    if (deep && found.ok) {
      try { const imgs = await realGenerate(V, cred.token, 'a tiny blue dot', '1:1'); push('真实出图', 'ok', `已返回 ${imgs.length} 个结果（仅计一次）`) }
      catch (e) { push('真实出图', 'fail', e.message) }
    }
    const ok = steps.every((s) => s.status !== 'fail')
    return { ok, steps, hint: ok ? '专用 WorkBuddy 通道检测完成' : '按失败项检查登录或目录' }
  }
  if (V.kind === 'trae' || V.key === 'trae') {
    const cred = traeCredential()
    if (!cred) return { ok: false, steps: [{ label: 'Trae 登录', status: 'fail', detail: '~/.dsh/.trae-auth.<region>.json 里没有 token' }], hint: '先在 Trae 插件登录' }
    push('Trae 登录', 'ok', `${cred.region} 区${cred.account ? ' · ' + cred.account : ''}${cred.expired ? '（token 已过期，待 Trae 插件刷新）' : ''}`)
    // get_resource_url 换签名地址不产生积分，却是同一条鉴权链：用它验 token 最省。
    // body 必须正是 {uri_list:[...]}；认不出的 key 回空串（HTTP 200），401/403 才是凭据问题。
    const base = traeImageBase(cred.region)
    try {
      const r = await fetch(`${base}/api/ide/v1/get_resource_url`, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: {
          'content-type': 'application/json', accept: 'application/json',
          authorization: `Cloud-IDE-JWT ${cred.token}`, 'x-ide-token': cred.token,
          'x-app-id': TRAE_APP_ID, 'x-plugin-channel': 'icube-ai', 'request-traffic-type': 'prod',
        },
        body: JSON.stringify({ uri_list: ['__imagegen_probe__'] }),
      })
      if (r.ok) push('鉴权 /get_resource_url', 'ok', `HTTP ${r.status}，token 有效（未消耗积分）`)
      else if (r.status === 401 || r.status === 403) return { ok: false, steps: [...steps, { label: '鉴权 /get_resource_url', status: 'fail', detail: `HTTP ${r.status} — 凭据被拒，去 Trae 插件重新登录` }], hint: '凭据失效' }
      else push('鉴权 /get_resource_url', 'warn', `HTTP ${r.status}（生成时再验）`)
    } catch (e) { push('鉴权 /get_resource_url', 'warn', `探测失败：${e.message}`) }
    if (deep) {
      try { const imgs = await realGenerate(V, cred.token, 'a tiny blue dot', '1:1'); push('真实出图', 'ok', `已返回 ${imgs.length} 个结果（按张计积分）`) }
      catch (e) { push('真实出图', 'fail', e.message) }
    }
    const ok = steps.every((s) => s.status !== 'fail')
    return { ok, steps, hint: ok ? '专用 Trae 通道检测完成（真实出图按张扣积分）' : '按失败项检查登录状态' }
  }
  let host = ''
  try { host = new URL(V.endpoint).hostname } catch { /* noop */ }

  // 1) DNS
  try {
    if (!host) throw new Error('无主机名')
    await lookup(host, { all: true })
    push('域名解析', 'ok', `${host} 解析成功`)
  } catch (e) { push('域名解析', 'fail', e.message); return { ok: false, steps, hint: '检查 baseUrl 拼写' } }

  // 2) 鉴权探测（存在 /models 时实际请求，免费源跳过）
  const key = keyOf(V)
  if (V.free) {
    push('鉴权', 'skip', '免 key 通道')
  } else if (!key) {
    push('鉴权', 'fail', `缺 API key（填 apiKey 或环境变量 ${V.keyEnv || '—'}）`)
    return { ok: false, steps, hint: '填了 key 才能用；体验额度网页凭证不是 API key' }
  } else if (V.modelsUrl) {
    try {
      const r = await fetch(V.modelsUrl, { method: 'GET', headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) })
      const t = (await r.text()).slice(0, 160)
      if (r.ok) push('鉴权 /models', 'ok', `HTTP ${r.status}，key 有效`)
      else if (r.status === 401 || r.status === 403) {
        push('鉴权 /models', 'fail', `HTTP ${r.status} InvalidApiKey — ${t}`)
        return { ok: false, steps, hint: 'key 无效/是网页体验凭证，去 API 控制台建 API Key' }
      } else push('鉴权 /models', 'warn', `HTTP ${r.status}（端点形态差异，生成时再验）— ${t}`)
    } catch (e) { push('鉴权 /models', 'warn', `探测失败：${e.message}`) }
  } else {
    push('鉴权', 'warn', '该预设无 /models 端点，跳过（生成时验证）')
  }

  // 3) 端点连通性（HEAD / GET，不产生积分消耗）
  try {
    const r = await fetch(V.endpoint, { method: 'HEAD', signal: AbortSignal.timeout(15000) })
    push('端点连通', r.status < 500 ? 'ok' : 'warn', `HTTP ${r.status}（${V.endpoint}）`)
  } catch (e) { push('端点连通', 'warn', e.message) }

  // 4) 深度测试：生成一张 64px 小图，会占用一次额度或限流窗口
  if (deep) {
    try {
      const imgs = await realGenerate(V, key, 'a tiny blue dot', '1:1')
      push('真实出图', imgs.length ? 'ok' : 'fail', imgs.length ? `成功，${imgs[0].data.byteLength} bytes` : '未返回图片')
    } catch (e) { push('真实出图', 'fail', e.message) }
  }
  const ok = steps.every((s) => s.status !== 'fail')
  return { ok, steps, hint: ok ? '可用' : '按上面失败项修正（多半是 baseUrl 路径或 key）' }
}

/** 深度测试用的简化生成实现，复用主运行时的请求逻辑。 */
async function realGenerate(V, key, prompt, aspect) {
  const size = V.sizeSep === '*' ? '512*512' : '512x512'
  let url = V.endpoint, init
  if (V.kind === 'workbuddy') {
    const cred = workbuddyCredential()
    if (!cred) throw new Error('WorkBuddy 未登录')
    const base = cred.region === 'global' ? 'https://www.workbuddy.ai' : 'https://copilot.tencent.com'
    url = `${base}/v2/images/generations`
    const headers = { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${cred.token}`, 'user-agent': 'WorkBuddy/5.36.1', 'x-product': 'WorkBuddy' }
    if (cred.uid) headers['x-user-id'] = cred.uid
    if (cred.domain) headers['x-domain'] = cred.domain
    init = { method: 'POST', headers, body: JSON.stringify({ model: V.model, prompt, size: '512x512', n: 1 }) }
  } else if (V.kind === 'trae') {
    // Trae 的尺寸下限是 3686400 像素，所谓「小图」也只能到 2k 预设。
    const cred = traeCredential()
    if (!cred) throw new Error('Trae 未登录')
    const headers = traeHeadersOf(cred)
    const sub = await fetch(`${traeImageBase(cred.region)}/api/ide/v1/tool_text_to_image`, {
      method: 'POST', headers, body: JSON.stringify({ prompt, image_size: '2k' }), signal: AbortSignal.timeout(120000),
    })
    if (!sub.ok) throw new Error(`HTTP ${sub.status}: ${(await sub.text()).slice(0, 160)}`)
    const sj = JSON.parse(await sub.text())
    if (sj?.code !== undefined && sj.code !== 0) throw new Error(`上游 code ${sj.code}: ${String(sj.message || '').slice(0, 160)}`)
    const uri = typeof sj?.uri === 'string' ? sj.uri : ''
    if (!uri) throw new Error('应答里没有图片 uri')
    const rj = await fetch(`${traeImageBase(cred.region)}/api/ide/v1/get_resource_url`, {
      method: 'POST', headers, body: JSON.stringify({ uri_list: [uri] }), signal: AbortSignal.timeout(30000),
    })
    if (!rj.ok) throw new Error(`换签名地址 HTTP ${rj.status}`)
    const signed = (JSON.parse(await rj.text())?.url_map ?? {})[uri]
    if (typeof signed !== 'string' || !signed) throw new Error('url_map 里没有这个 key（图已生成，地址没给）')
    const img = await fetch(signed, { signal: AbortSignal.timeout(120000) })
    if (!img.ok) throw new Error(`下载图片 HTTP ${img.status}`)
    return [{ data: new Uint8Array(await img.arrayBuffer()) }]
  } else if (V.kind === 'mm') {
    init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: V.model, input: { messages: [{ role: 'user', content: [{ text: prompt }] }] }, parameters: { size, watermark: false, n: 1 } }) }
  } else if (V.kind === 'wanx') {
    init = { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashscope-async': 'enable' }, body: JSON.stringify({ model: V.model, input: { prompt }, parameters: { size, n: 1 } }) }
  } else if (V.kind === 'pollinations') {
    url = `${V.endpoint}${encodeURIComponent(prompt)}?width=64&height=64&model=${encodeURIComponent(V.model)}`
    init = { method: 'GET' }
  } else {
    init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: V.model, prompt, size, n: 1, response_format: 'b64_json' }) }
  }
  if (key) init.headers = { ...init.headers, authorization: `Bearer ${key}` }
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(90000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`)
  const buf = new Uint8Array(await r.arrayBuffer())
  if (V.kind === 'wanx') {
    const j = JSON.parse(Buffer.from(buf).toString('utf8'))
    return j?.output?.task_id ? [{ data: new Uint8Array(0), taskId: j.output.task_id }] : []
  }
  if (buf[0] === 0x89 || buf[0] === 0xff) return [{ data: buf }]
  const txt = Buffer.from(buf).toString('utf8')
  try {
    const j = JSON.parse(txt)
    if (j?.code !== undefined && j.code !== 0) throw new Error(`上游 code ${j.code}: ${txt.slice(0, 160)}`)
    const urls = (Array.isArray(j?.data?.data) ? j.data.data : []).map((x) => x?.url).filter(Boolean)
    if (urls.length) return urls.map((url) => ({ data: new Uint8Array(64), url }))
  } catch (e) { if (V.kind === 'workbuddy') throw e }
  const m = /https?:\/\/[^\s"']+\.(?:png|jpe?g)[^\s"']*/iu.exec(txt) || /"b64_json"\s*:\s*"([^"]+)"/u.exec(txt)
  if (m) return [{ data: new Uint8Array(64) }]
  throw new Error('响应里没有图片或图片 URL')
}
