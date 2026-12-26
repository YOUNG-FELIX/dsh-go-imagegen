// imagegen —— 生图运行时。
//
// 职责：供应商注册与解析、模型自动发现、可用性探测、单通道生成、
// 图片落盘与内联附件、/imagegen 静态路由，以及供原生面板和设置页调用的 HTTP 接口。

import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, rm, stat, realpath } from 'node:fs/promises'
import { readFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import * as enh from './enhance.mjs'
import * as vmgr from './vendors.mjs'
import { VideoTaskStore } from './tasks.mjs'
import { installPicker } from './picker.mjs'

export const name = 'imagegen'
export const inject = ['tools']
export const IMAGEGEN_SETTINGS_NS = 'imagegen'

// ---------------------------------------------------------------------------
// 供应商注册表（内置预设）。新增供应商时在此追加一条，或写入设置页 customProviders。
// kind：mm（多模态同步）、wanx（异步任务）、openai（/images/generations）、
//       gen-task（异步提交 + 轮询）、pollinations（免费直链）。
// order 越小优先级越高；free 表示不需要 key。
// ---------------------------------------------------------------------------
const MM_PATH = '/api/v1/services/aigc/multimodal-generation/generation'
const WANX_SUBMIT = '/api/v1/services/aigc/text2image/image-synthesis'
const WANX_POLL = '/api/v1/tasks/'
// TokenHub 异步生成任务：POST {base}/generation/tasks 提交，GET {base}/generation/tasks/{id} 轮询。
// 这两个路径挂在根域下，不带 /v1 前缀（与 /v1/chat/completions 不同）。
const GENTASK_SUBMIT = '/generation/tasks'
const GENTASK_POLL = '/generation/tasks/'

const VENDOR_PRESETS = [
  {
    key: 'qwen-mm', kind: 'mm', order: 10, label: '通义千问 / 万相（多模态，画质最好，无水印）',
    host: 'maas.qianwenaiapi.com', endpoint: `https://maas.qianwenaiapi.com${MM_PATH}`,
    modelsUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1/models',
    model: 'wan2.7-image-pro', keyNames: ['DASHSCOPE_API_KEY', 'ALIYUN_API_KEY'], sizeSep: '*',
    models: [], // 自动发现填充（wan2.7 系列置顶，见 QUALITY）
  },
  {
    key: 'qwen-wanx', kind: 'wanx', order: 20, label: '通义万相 wanx2.1（异步，稳定兜底）',
    host: 'dashscope.aliyuncs.com', endpoint: `https://dashscope.aliyuncs.com${WANX_SUBMIT}`,
    model: 'wanx2.1-t2i-turbo', keyNames: ['DASHSCOPE_API_KEY', 'ALIYUN_API_KEY'], sizeSep: '*',
    models: ['wanx2.1-t2i-turbo', 'wanx2.1-t2i-plus', 'wanx2.0-t2i-turbo'],
  },
  {
    key: 'doubao', kind: 'openai', order: 30, label: '火山方舟 Seedream（需 ARK key / 余额）',
    host: 'ark.cn-beijing.volces.com', endpoint: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
    model: 'doubao-seedream-5-0-pro-260628', keyNames: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'], sizeSep: 'x',
    models: ['doubao-seedream-5-0-pro-260628', 'doubao-seedream-4-0-250828'],
  },
  {
    key: 'pollinations', kind: 'pollinations', order: 90, label: 'Pollinations（免费、无 key、无画面水印）',
    host: 'image.pollinations.ai', endpoint: 'https://image.pollinations.ai/prompt/',
    model: 'flux', free: true, models: ['flux', 'turbo'],
  },
]

// 模型质量排序正则，用于对自动发现的结果排序。
// wan2.7 系列排在 qwen-image 系列之前：后者需要单独购买额度，
// 未开通时返回 403 AccessDenied.Unpurchased。
const QUALITY = [
  /wan2\.7-image-pro/i, /wan2\.7-image/i,
  /qwen-image-2\.1-turbo/i, /qwen-image-3\.0-pro/i, /qwen-image-3\.0/i,
  /qwen-image-2\.1-pro/i, /qwen-image-2\.0-pro/i,
  /z-image-turbo/i, /qwen-image/i, /pro/i,
]
function qualityRank(id) {
  const i = QUALITY.findIndex((re) => re.test(id))
  return i === -1 ? QUALITY.length : i
}

// ---------------------------------------------------------------------------
// 网络、下载与计费边界
// ---------------------------------------------------------------------------
const RETRYABLE = new Set([429, 500, 502, 503, 504])
const RETRY_BASE = 400
const MAX_ERR = 400
const MAX_B64 = 64 * 1024 * 1024
const MAX_DL = 32 * 1024 * 1024
const MAX_VIDEO = 128 * 1024 * 1024
const MAX_JSON = 4 * 1024 * 1024
const MAX_HOPS = 3
const REDIRECT = new Set([301, 302, 303, 307, 308])

function sleep(ms, signal) {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolvePromise() }, ms)
    function onAbort() { clearTimeout(t); reject(signal.reason ?? new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 仅幂等查询默认重试；POST/提交任务一律只发一次，避免重复扣积分。 */
async function fetchRetry(url, init = {}, signal, { retries } = {}) {
  const method = String(init.method || 'GET').toUpperCase()
  const idempotent = method === 'GET' || method === 'HEAD'
  const attempts = retries === undefined ? (idempotent ? 3 : 1) : Math.max(1, retries + 1)
  // 非幂等提交不自动跟随 307/308，避免 fetch 原样重发 body 形成第二次扣费。
  const redirect = init.redirect ?? (idempotent ? 'follow' : 'manual')
  for (let a = 1; a <= attempts; a++) {
    let r
    try { r = await fetch(url, { ...init, signal, redirect }) }
    catch (e) {
      if (signal?.aborted || e?.name === 'AbortError' || a >= attempts) throw e
      await sleep(RETRY_BASE * 2 ** (a - 1), signal); continue
    }
    if (r.ok || !RETRYABLE.has(r.status) || a >= attempts) return r
    await r.body?.cancel().catch(() => {})
    const retryAfter = Number(r.headers.get('retry-after'))
    const delay = Number.isFinite(retryAfter) ? Math.min(10_000, Math.max(0, retryAfter * 1000)) : RETRY_BASE * 2 ** (a - 1)
    await sleep(delay, signal)
  }
  throw new Error('[imagegen] 请求重试计数异常')
}

function strictType(d) {
  if (d.byteLength >= 8 && d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47) return 'image/png'
  if (d.byteLength >= 3 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) return 'image/jpeg'
  if (d.byteLength >= 12 && Buffer.from(d.subarray(0, 4)).toString('ascii') === 'RIFF' && Buffer.from(d.subarray(8, 12)).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}
function imageExtension(mediaType) { return mediaType === 'image/jpeg' ? '.jpg' : mediaType === 'image/webp' ? '.webp' : '.png' }
function isMp4(d) { return d.byteLength >= 12 && Buffer.from(d.subarray(4, 8)).toString('ascii') === 'ftyp' }

const BLOCKED = new BlockList()
for (const [n, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED.addSubnet(n, p, 'ipv4')
for (const [n, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(n, p, 'ipv6')
// 198.18.0.0/15 是 RFC 2544 保留段，同时也是 Clash / Surge / sing-box 等代理的
// fake-ip 默认池。手机上开着这类代理时，所有域名（含腾讯 COS 图床）都解析到
// 198.18.x.x，把它当内网拦会连上游返回的图片都下不来。这里单独标记：
// 仍然不放行 10/127/192.168 等真内网，只承认「本机 DNS 被 fake-ip 接管」。
const FAKE_IP = new BlockList()
FAKE_IP.addSubnet('198.18.0.0', 15, 'ipv4')
function isFakeIp(address) {
  const h = normHost(address)
  return isIP(h) === 4 && FAKE_IP.check(h, 'ipv4')
}
function normHost(h) { const t = h.trim().toLowerCase().replace(/^\[|\]$/g, ''); return t.endsWith('.') ? t.slice(0, -1) : t }
function localHost(h) { return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') }
function blockedAddress(address) {
  const h = normHost(address)
  const family = isIP(h)
  if (family === 0) return false
  if (BLOCKED.check(h, family === 6 ? 'ipv6' : 'ipv4')) return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(h)
  return mapped ? BLOCKED.check(mapped[1], 'ipv4') : false
}
async function resolveTarget(h) {
  if (localHost(h)) return { kind: 'private', records: [{ address: '127.0.0.1', family: 4 }] }
  if (isIP(h) !== 0) {
    if (isFakeIp(h)) return { kind: 'fakeip', records: [{ address: h, family: isIP(h) }] }
    return { kind: blockedAddress(h) ? 'private' : 'public', records: [{ address: h, family: isIP(h) }] }
  }
  try {
    const records = await dnsLookup(h, { all: true, verbatim: true })
    if (records.length === 0) return { kind: 'unknown', records }
    // 全部落在 fake-ip 池才认定为代理接管；混进真内网地址一律按内网处理。
    if (records.every((r) => isFakeIp(r.address))) return { kind: 'fakeip', records }
    return { kind: records.some((r) => blockedAddress(r.address)) ? 'private' : 'public', records }
  } catch { return { kind: 'unknown', records: [] } }
}
async function targetKind(h) { return (await resolveTarget(h)).kind }
async function assertSafeUrl(raw, allowPrivate) {
  let u; try { u = new URL(raw) } catch { throw new Error('[imagegen] 下载 URL 不合法') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('[imagegen] 下载 URL 协议不支持')
  if (u.username || u.password) throw new Error('[imagegen] 下载 URL 不允许携带用户信息')
  const target = await resolveTarget(normHost(u.hostname))
  if (target.kind === 'unknown') throw new Error('[imagegen] 无法解析下载 URL 主机')
  // fakeip 只表示本机 DNS 被代理接管，连接仍由代理按域名转发，不是内网跳板。
  if (target.kind === 'private' && !allowPrivate) throw new Error('[imagegen] 拒绝下载指向内网的内容')
  return { u, records: target.records }
}

function cancelResponse(r) {
  try { r?.body?.destroy?.() } catch {}
  try { r?.body?.cancel?.()?.catch?.(() => {}) } catch {}
}
function wrapNodeResponse(body) {
  return {
    status: body.statusCode || 0,
    ok: (body.statusCode || 0) >= 200 && (body.statusCode || 0) < 300,
    body,
    headers: { get(name) { const v = body.headers[String(name).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : (v ?? null) } },
  }
}
/** DNS 校验结果直接交给 lookup，TLS 仍用原域名做 SNI 与证书校验，消除二次解析换 IP 的窗口。 */
function requestPinned(u, records, signal) {
  return new Promise((resolvePromise, reject) => {
    const transport = u.protocol === 'https:' ? httpsRequest : httpRequest
    const req = transport(u, {
      method: 'GET',
      headers: { accept: 'image/*,video/mp4,application/octet-stream', 'user-agent': 'dsh-go-imagegen/0.5' },
      servername: u.hostname,
      lookup(_hostname, options, cb) {
        if (!records.length) { cb(new Error('没有可固定的 DNS 记录')); return }
        if (options?.all) { cb(null, records.map((r) => ({ address: r.address, family: r.family }))); return }
        const rec = records[0]
        cb(null, rec.address, rec.family)
      },
    }, (res) => { cleanup(); resolvePromise(wrapNodeResponse(res)) })
    const onAbort = () => { req.destroy(signal?.reason ?? new Error('aborted')); reject(signal?.reason ?? new Error('aborted')) }
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    req.once('error', (e) => { cleanup(); reject(e) })
    if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true })
    req.end()
  })
}
async function openDownload(raw, allowPrivate, signal) {
  let target = raw
  for (let hop = 0; ; hop++) {
    const { u, records } = await assertSafeUrl(target, allowPrivate)
    const r = await requestPinned(u, records, signal)
    if (!REDIRECT.has(r.status)) return r
    cancelResponse(r)
    if (hop >= MAX_HOPS) throw new Error('[imagegen] 下载 URL 重定向过多')
    const loc = r.headers.get('location')
    if (!loc) throw new Error('[imagegen] 重定向缺少 Location')
    target = new URL(loc, u).href
  }
}

/** 流式读取并硬性限长；不再先把整个响应 arrayBuffer 进内存。 */
async function readResponseBytes(r, max, label) {
  const declared = Number(r.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) { cancelResponse(r); throw new Error(`[imagegen] ${label} 响应过大`) }
  const chunks = []
  let total = 0
  try {
    if (r.body && typeof r.body[Symbol.asyncIterator] === 'function') {
      for await (const chunk of r.body) {
        const buf = Buffer.from(chunk)
        total += buf.byteLength
        if (total > max) throw new Error(`[imagegen] ${label} 响应超过 ${Math.floor(max / 1024 / 1024)}MB`)
        chunks.push(buf)
      }
    } else {
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.byteLength > max) throw new Error(`[imagegen] ${label} 响应过大`)
      return new Uint8Array(buf)
    }
  } catch (e) { cancelResponse(r); throw e }
  return new Uint8Array(Buffer.concat(chunks, total))
}
async function readJson(r, label, max = MAX_JSON) {
  const bytes = await readResponseBytes(r, max, label)
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')) }
  catch { throw new Error(`[imagegen] ${label} 返回了无效 JSON`) }
}
async function materialize(item, label, signal) {
  if (item.b64 !== undefined) {
    if (item.b64.length > MAX_B64) throw new Error(`[imagegen] ${label} base64 过大`)
    const clean = item.b64.replace(/^data:image\/[a-z0-9.+-]+;base64,/iu, '')
    if (!/^[A-Za-z0-9+/\s]*={0,2}$/u.test(clean)) throw new Error(`[imagegen] ${label} base64 格式错误`)
    const data = new Uint8Array(Buffer.from(clean, 'base64'))
    const mediaType = strictType(data)
    if (!mediaType) throw new Error(`[imagegen] ${label} 不是有效的 PNG/JPEG/WebP`)
    return { data, mediaType }
  }
  const r = await openDownload(item.url, item.allowPrivate === true, signal)
  if (!r.ok) { cancelResponse(r); throw new Error(`[imagegen] 图片下载失败 (HTTP ${r.status})`) }
  const bytes = await readResponseBytes(r, MAX_DL, label)
  const mediaType = strictType(bytes)
  if (!mediaType) throw new Error(`[imagegen] ${label} URL 返回的不是 PNG/JPEG/WebP`)
  return { data: bytes, mediaType }
}
async function errorDetail(r) {
  try { return Buffer.from(await readResponseBytes(r, 64 * 1024, '错误')).toString('utf8').slice(0, MAX_ERR) } catch { return '' }
}

/** 把任意响应解成图片数组：兼容二进制、OpenAI b64/url、多模态 output.choices、wanx results。 */
async function decodeResponse(response, label, signal) {
  if (!response.ok) throw new Error(`[imagegen] ${label} 请求失败 (HTTP ${response.status}): ${await errorDetail(response)}`)
  const bytes = await readResponseBytes(response, MAX_B64, label)
  if (bytes.byteLength === 0) throw new Error(`[imagegen] ${label} 空响应`)
  const ct = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (ct.startsWith('image/') || (!ct.includes('json') && strictType(bytes))) {
    const mediaType = strictType(bytes)
    if (!mediaType) throw new Error(`[imagegen] ${label} 图片格式不受支持`)
    return [{ data: bytes, mediaType }]
  }
  let payload
  try { payload = JSON.parse(Buffer.from(bytes).toString('utf8').trim()) } catch {
    throw new Error(`[imagegen] ${label} 响应既不是图片也不是 JSON: ${Buffer.from(bytes).toString('utf8').slice(0, 200)}`)
  }
  if (payload?.error && typeof payload.error === 'object') throw new Error(`[imagegen] ${label} 返回错误: ${JSON.stringify(payload.error).slice(0, MAX_ERR)}`)
  const mm = enh.extractMmImage(payload)
  if (mm) return [await materialize({ ...mm, allowPrivate: false }, label, signal)]
  const items = []
  for (const e of (Array.isArray(payload?.data) ? payload.data : [])) {
    if (typeof e?.b64_json === 'string') items.push({ b64: e.b64_json })
    else if (typeof e?.url === 'string' && /^https?:/iu.test(e.url)) items.push({ url: e.url, allowPrivate: false })
  }
  if (items.length === 0) throw new Error(`[imagegen] ${label} 响应里没有图片: ${JSON.stringify(payload).slice(0, 240)}`)
  return Promise.all(items.map((i) => materialize(i, label, signal)))
}

function isLoopbackRequest(req) {
  const remote = String(req.socket?.remoteAddress || '')
  const remoteOk = remote === '::1' || remote === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/u.test(remote)
  if (!remoteOk) return false
  if (String(req.headers?.['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false
  try {
    const host = req.headers?.host || ''
    const h = normHost(new URL(`http://${host}`).hostname)
    if (!(h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/u.test(h))) return false
    const origin = req.headers?.origin
    if (origin) {
      const o = new URL(origin)
      if (!['http:', 'https:'].includes(o.protocol) || o.host.toLowerCase() !== String(host).toLowerCase()) return false
    }
    return true
  } catch { return false }
}

function vendorRevision(list) {
  return createHash('sha256').update(JSON.stringify(list ?? [])).digest('hex')
}

// ---------------------------------------------------------------------------
// 配置（字段与设置页 client.js 保持一致）
// ---------------------------------------------------------------------------
const live = (f) => typeof Schema.object({}).volatile === 'function' ? f.volatile() : f
export const Config = Schema.object({
  defaultProvider: live(Schema.string().default('auto')),
  apiKeys: live(Schema.dict(Schema.string().role('secret')).default({})),
  baseUrls: live(Schema.dict(Schema.string()).default({})),
  models: live(Schema.dict(Schema.any()).default({})),
  // 每供应商的清晰度上限（可选）：按通道 key 配最长边 / 总像素，quality 档位会被它截断。
  maxEdge: live(Schema.dict(Schema.any()).default({})),
  maxPixels: live(Schema.dict(Schema.any()).default({})),
  customProviders: live(Schema.dict(Schema.any()).default({})),
  outDir: live(Schema.string().default('')),
  imageDir: live(Schema.string().default('')),
  videoDir: live(Schema.string().default('')),
  audioDir: live(Schema.string().default('')),
  attachToConversation: live(Schema.boolean().default(true)),
  // true = 图片以 base64 附件内嵌进对话（源文件删除后仍可显示）；
  // false = 只返回 /imagegen 链接与落盘路径。
  inlineAttach: live(Schema.boolean().default(true)),
  count: live(Schema.number().step(1).min(1).max(4).default(1)),
  aspect: live(Schema.union(['1:1', '2:3', '3:4', '9:16', '16:9']).default('2:3')),
  requestTimeoutMs: live(Schema.number().default(300_000)),
  // 增强字段
  priority: live(Schema.array(Schema.string()).default([])),   // 供应商优先级覆盖，如 ['qwen-mm','pollinations']
  disabledVendors: live(Schema.array(Schema.string()).default([])),
  pollinationsEnabled: live(Schema.boolean().default(true)),
  autoDiscover: live(Schema.boolean().default(true)),
  qualityPrompt: live(Schema.boolean().default(true)),
  // 清晰度档位：standard≈1MP / high≈2.3MP / ultra≈4.2MP / max≈8.4MP；
  // 实际尺寸 = min(档位上限, 供应商上限)，按画幅吃满。
  quality: live(Schema.union(['standard', 'high', 'ultra', 'max']).default('ultra')),
})
function unbox(f, d) {
  if (f === undefined || f === null) return d
  if (typeof f === 'object' && typeof f.get === 'function') { const v = f.get(); return v === undefined || v === null ? d : v }
  return f
}
const QUALITY_SUFFIX = '\n画面要求：专业级商业设计，构图完整、光影自然、细节精致、色彩协调；明确主体、材质与配色，避免卡通纸片感。'
function buildPrompt(desc, lines, qualityOn) {
  let p = String(desc || '').trim()
  if (Array.isArray(lines) && lines.length) p += `\n图内文字（逐字精确渲染）：${lines.map((l) => `「${l}」`).join('')}`
  if (qualityOn !== false) p += QUALITY_SUFFIX
  return p
}

// ---------------------------------------------------------------------------
// 运行时：供应商解析、自动发现、可用性探测与单次选择
// ---------------------------------------------------------------------------
function envKey(names) {
  for (const n of names || []) { const v = process.env[n]; if (typeof v === 'string' && v.trim()) return v.trim() }
  return undefined
}
/**
 * 读取 DSH 凭据文件中的 API key。
 *
 * 来源为 $DSH_HOME/.credentials.yaml 的 refs: 段，用户在模型配置中填写的
 * key 记录于此；插件另存明文 key 会与该配置不一致。
 *
 * 结果缓存 5 秒，避免一次生成中解析多个供应商时重复读盘。
 */
let credCache = { at: 0, map: {}, ok: false }

// 凭据文件的候选路径与 refs 解析统一在 vendors.mjs（credentialFileCandidates /
// parseCredentialRefs），与原生面板共用同一套口径；这里只保留 5 秒成功缓存。
function dshCredentials() {
  const now = Date.now()
  // 仅在成功读到内容时缓存；读空或失败不缓存，
  // 避免凭据文件晚于引擎就绪时，5 秒内所有请求都拿不到 key。
  if (credCache.ok && now - credCache.at < 5_000) return credCache.map
  let map = {}
  let ok = false
  for (const file of vmgr.credentialFileCandidates()) {
    try {
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      const parsed = vmgr.parseCredentialRefs(text)
      if (Object.keys(parsed).length > 0) {
        map = parsed
        ok = true
        break
      }
    } catch {}
  }
  credCache = { at: now, map, ok }
  return map
}

function resolveKey(vendor, cfg) {
  // WorkBuddy 的「key」是插件 vault 里的 accessToken，不走常规凭据链。
  if (vendor.kind === 'workbuddy') {
    const cred = vmgr.workbuddyCredential()
    return cred === undefined ? undefined : cred.token
  }
  // Trae 同理：key 是 Trae 插件镜像出来的登录 token，不落设置页、不进凭据链。
  if (vendor.kind === 'trae') {
    const cred = vmgr.traeCredential()
    return cred === undefined ? undefined : cred.token
  }
  // 优先级由高到低：
  //   1. DSH 凭据文件，用户在模型配置中填写的 key 落于此
  //   2. 设置页 apiKeys
  //   3. 环境变量
  //   4. vendor.apiKey 明文，仅兼容旧配置
  const alias = vendor.key.startsWith('qwen') ? 'qwen' : vendor.key
  const creds = dshCredentials()
  // 候选 key 名统一由 vendors.mjs 的 keyNamesForVendor 给出（声明的 keyEnv /
  // keyNames → 已知供应商专有表 → 按供应商名推测），与原生面板的 key 有无
  // 判定共用同一套名字，不再各维护一份。
  const names = vmgr.keyNamesForVendor(vendor)
  for (const n of names) {
    if (typeof creds[n] === 'string' && creds[n].trim()) return creds[n].trim()
  }
  const fromSettings = cfg.apiKeys?.[vendor.key] || cfg.apiKeys?.[alias]
  if (typeof fromSettings === 'string' && fromSettings.trim()) return fromSettings.trim()
  const fromEnv = envKey(names)
  if (fromEnv) return fromEnv
  // 明文 apiKey 仅作兼容旧配置的兜底；凭据文件命中已在上面返回，
  // 这里直接用明文（旧实现在此处重复查一遍 creds 的循环是死代码，已删）。
  if (typeof vendor.apiKey === 'string' && vendor.apiKey.trim()) return vendor.apiKey.trim()
  return undefined
}

/** 应用 baseUrls 覆盖：仅替换 host，丢弃用户填写地址中的路径。
 *  用户常填 https://host/compatible-mode/v1，保留该路径会拼坏
 *  多模态与异步接口的原生路径（如 /compatible-mode/v1/api/v1/...）。
 *  mm / wanx 走各自原生路径，只有 /models 与 openai 端点需要跟随 host。 */
function applyBaseUrl(vendor, cfg) {
  const bu = cfg.baseUrls?.[vendor.key] || cfg.baseUrls?.[vendor.key.startsWith('qwen') ? 'qwen' : vendor.key]
  if (typeof bu !== 'string' || !/^https?:\/\//iu.test(bu)) return vendor
  try {
    const u = new URL(bu)
    const host = u.host
    const ep = new URL(vendor.endpoint)
    ep.host = host
    const mu = vendor.modelsUrl ? new URL(vendor.modelsUrl) : undefined
    if (mu) mu.host = host
    return { ...vendor, host, endpoint: ep.toString().replace(/\/$/, ''), modelsUrl: mu?.toString() }
  } catch { return vendor }
}

// 供应商有序列表缓存：由 /imagegen/vendors 保存后立即刷新，启动时从磁盘载入。
// 顺序即优先顺序；列表存在时取代内置 VENDOR_PRESETS。
let vendorListCache = null
function refreshVendorCache(list) { vendorListCache = Array.isArray(list) ? list : null }

/**
 * 刷新供应商缓存（含宿主池）。
 * 调用方在真正需要列表前 await 一次，避免引擎启动初期缓存为空。
 */
async function ensureVendorCache() {
  try {
    const list = await vmgr.loadVendors()
    if (Array.isArray(list) && list.length) refreshVendorCache(list)
  } catch { /* 读不到就保持同步版缓存 */ }
  if (vendorListCache === null || vendorListCache.length === 0) {
    try { vendorListCache = vmgr.loadVendorsSync() } catch { vendorListCache = null }
  }
}

/**
 * 当前生效的供应商有序列表。
 * 缓存为空时同步读一次盘，不回落到 VENDOR_PRESETS：
 * apply() 中的 loadVendors() 是异步的，启动初期缓存可能仍为空。
 */
function currentVendorList(cfg) {
  if (vendorListCache === null || vendorListCache.length === 0) {
    try { vendorListCache = vmgr.loadVendorsSync() } catch { vendorListCache = null }
  }
  if (Array.isArray(vendorListCache) && vendorListCache.length) {
    return vendorListCache.filter((v) => v.enabled !== false)
  }
  const disabled = new Set(unbox(cfg?.disabledVendors, []) || [])
  return VENDOR_PRESETS.filter((v) => !disabled.has(v.key))
}

/** 把「供应商配置项」统一成运行时 row（兼容内置预设与设置页保存的列表项）。 */
function toRuntimeRow(raw) {
  const kind = raw.kind || (raw.supportsN === undefined ? 'openai' : raw.kind)
  const endpoint = raw.endpoint && /^https?:/iu.test(raw.endpoint)
    ? raw.endpoint
    : `${String(raw.baseUrl || '').replace(/\/+$/u, '')}${String(raw.endpoint || '').startsWith('/') ? '' : '/'}${raw.endpoint || ''}`
  let modelsUrl = raw.modelsUrl || ''
  if (modelsUrl && !/^https?:/iu.test(modelsUrl)) {
    modelsUrl = `${String(raw.baseUrl || '').replace(/\/+$/u, '')}${modelsUrl.startsWith('/') ? '' : '/'}${modelsUrl}`
  }
  const model = raw.model || 'default'
  const models = Array.isArray(raw.models) && raw.models.length ? [...raw.models] : [model]
  const host = (() => { try { return new URL(endpoint).host } catch { return '' } })()
  const base = {
    key: raw.key, kind, label: raw.name || raw.label || raw.key,
    // gen-task 分支需用 baseUrl 拼接根域路径（TokenHub 的 /generation/tasks 不在 /v1 下），
    // 缺省时解析 URL 会失败。
    baseUrl: raw.baseUrl || '',
    host, endpoint, modelsUrl, model, models,
    // 元数据分类出的视频模型列表必须透传：selectVideoVendor 对名字看不出
    // 类型的视频模型只认 v.videos，丢了它这类模型永远选不中。
    videos: Array.isArray(raw.videos) ? raw.videos.filter((x) => typeof x === 'string' && x !== '') : [],
    sizeSep: raw.sizeSep || 'x', free: raw.free === true,
    ...(raw.supportsImage === true || raw.supportsImage === false ? { supportsImage: raw.supportsImage } : {}),
    ...(raw.sendWatermark === true || raw.sendWatermark === false ? { sendWatermark: raw.sendWatermark } : {}),
    apiKey: raw.apiKey || undefined,
    keyEnv: raw.keyEnv || undefined,
    keyNames: raw.keyEnv ? [raw.keyEnv] : (raw.keyNames || []),
    order: Number.isInteger(raw.order) ? raw.order : 50,
  }
  if (Number.isFinite(Number(raw.maxEdge)) && Number(raw.maxEdge) >= 256) base.maxEdge = Number(raw.maxEdge)
  if (Number.isFinite(Number(raw.maxPixels)) && Number(raw.maxPixels) >= 65536) base.maxPixels = Number(raw.maxPixels)
  return base
}

/** 内置预设 + 设置页自定义供应商（作为 openai 兼容供应商接入入口）。
 *  若设置页保存了有序供应商列表，则以它为准（顺序=优先顺序）。 */
function buildVendors(cfg) {
  const managed = currentVendorList(cfg)
  let list = managed.map(toRuntimeRow)
  // disabledVendors 与供应商列表里的 enabled 是两个入口，语义都是「停用这家」：
  //   原生面板写 imagegen-vendors.json 的 enabled，
  //   网页设置页写 cordis.patch.yml 的 disabledVendors。
  // 两者取并集：任一处标记停用即停用。
  const disabled = new Set(unbox(cfg.disabledVendors, []) || [])
  if (disabled.size > 0) list = list.filter((v) => !disabled.has(v.key))
  if (cfg.pollinationsEnabled === false) list = list.filter((v) => v.key !== 'pollinations')
  // priority 为显式指定的顺序：表内出现的供应商按它的位置排列，
  // 未出现的排在其后并保持自身 order。
  const prio = unbox(cfg.priority, []) || []
  if (prio.length) {
    list = list.map((v) => ({
      ...v,
      order: prio.includes(v.key) ? prio.indexOf(v.key) : 100 + (Number.isInteger(v.order) ? v.order : 50),
    }))
  }
  // 自定义供应商（设置页 customProviders：{name:{baseUrl,model,apiKey,...}}）
  const custom = unbox(cfg.customProviders, {}) || {}
  for (const [k, spec] of Object.entries(custom)) {
    if (!spec || typeof spec !== 'object' || !spec.baseUrl || !spec.model) continue
    const base = String(spec.baseUrl).replace(/\/+$/u, '')
    const ep = /\/images\/generations$/iu.test(base) ? base
      : /\/v\d+$/iu.test(base) ? `${base}/images/generations` : `${base}/v1/images/generations`
    list.push({
      key: k, kind: 'openai', order: 50, label: `自定义 ${k}`,
      host: (() => { try { return new URL(base).host } catch { return '' } })(),
      endpoint: ep, model: String(spec.model), sizeSep: spec.sizeSeparator || 'x',
      keyNames: spec.apiKeyEnv ? [spec.apiKeyEnv] : [],
      apiKey: typeof spec.apiKey === 'string' ? spec.apiKey : undefined,
      free: spec.apiKeyOptional === true,
      models: [String(spec.model)],
      ...(Number.isFinite(Number(spec.maxEdge)) ? { maxEdge: Number(spec.maxEdge) } : {}),
      ...(Number.isFinite(Number(spec.maxPixels)) ? { maxPixels: Number(spec.maxPixels) } : {}),
    })
  }
  // models 配置覆盖（设置页「模型」或 cordis.patch.yml 的 models.<通道>）
  const modelsCfg = unbox(cfg.models, {}) || {}
  for (const v of list) {
    const override = modelsCfg[v.key]
    if (typeof override === 'string' && override.trim()) { v.model = override.trim(); v.models = [v.model, ...v.models.filter((m) => m !== v.model)] }
    else if (override && typeof override === 'object' && typeof override.id === 'string') { v.model = override.id; v.models = [v.model, ...v.models.filter((m) => m !== v.model)] }
  }
  // 每供应商清晰度上限（可选）：设置页「清晰度上限」或 cordis.patch.yml 的 maxEdge.<通道> / maxPixels.<通道>
  const edgeCfg = unbox(cfg.maxEdge, {}) || {}
  const pxCfg = unbox(cfg.maxPixels, {}) || {}
  for (const v of list) {
    const e = Number(edgeCfg[v.key]); if (Number.isFinite(e) && e >= 256) v.maxEdge = e
    const p = Number(pxCfg[v.key]); if (Number.isFinite(p) && p >= 65536) v.maxPixels = p
  }
  list.sort((a, b) => a.order - b.order)
  // 免费兜底固定排在链尾，与工具描述中的顺序声明一致：
  // priority 列表中 pollinations 常位于 pool-* 之前，调整后低画质免费源
  // 不会先于宿主池被尝试。其余条目相对顺序不变。
  const free = list.filter((v) => v.free === true)
  if (free.length > 0 && free.length < list.length) {
    list = [...list.filter((v) => v.free !== true), ...free]
  }
  return list.map((v) => applyBaseUrl(v, cfg))
}

// 发现缓存：时间戳按供应商 key 存（map 值 = { at, models }）。
// 旧实现共用一个全局时间戳：任一家刷新都会把其它家的缓存「续命」，
// 过期判断失真；现每家独立计时 5 分钟。
let discoverCache = { map: new Map() }
async function discoverModels(vendor, key, signal) {
  if (!vendor.modelsUrl || !key) return vendor.models
  const cached = discoverCache.map.get(vendor.key)
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.models
  try {
    const r = await fetchRetry(vendor.modelsUrl, { method: 'GET', headers: { authorization: `Bearer ${key}` } }, signal)
    if (!r.ok) return vendor.models
    const j = await readJson(r, `${vendor.key} 模型清单`)
    const entries = Array.isArray(j?.data) ? j.data : []
    const picked = enh.pickImageModels(entries)
    const ordered = picked.length ? picked.sort((a, b) => qualityRank(a) - qualityRank(b)) : vendor.models
    discoverCache.map.set(vendor.key, { at: Date.now(), models: ordered })
    return ordered
  } catch { return vendor.models }
}

/** 单家探测超时：一家慢网关不拖住全部（各并发执行，单家 5 秒截断）。 */
const PROBE_PER_VENDOR_MS = 5_000
/** 探测结果缓存多久后视为「陈旧」；陈旧仍先返回旧缓存并由后台刷新。 */
const PROBE_TTL_MS = 5 * 60 * 1000
/** 后台刷新最小间隔，避免每次只读查询都打一整轮 /models。 */
const PROBE_BG_MIN_INTERVAL_MS = 10_000
/** 只读查询（status / models）内部总预算；显式 refresh 也受它约束。 */
const PROBE_TOTAL_BUDGET_MS = 30_000

function abortReasonOf(signal) {
  return signal?.reason ?? new Error('aborted')
}

/** 合并宿主的取消信号与内部截止时间。 */
function withTimeoutSignal(execSignal, timeoutMs) {
  const deadline = AbortSignal.timeout(timeoutMs)
  return execSignal ? AbortSignal.any([execSignal, deadline]) : deadline
}

/**
 * 一个带 signal 的等待：取消时立刻结束，不留未处理的 Promise 拒绝。
 * 底层 promise 的拒绝总会被接住（取消后它的结果被丢弃）。
 */
function raceAbort(promise, signal) {
  if (!signal) return Promise.resolve(promise)
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {})
    return Promise.reject(abortReasonOf(signal))
  }
  return new Promise((resolvePromise, reject) => {
    const onAbort = () => reject(abortReasonOf(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err) },
    )
  })
}

/** 可用性探测：对每个供应商给出 {available, reason, models}。不花积分（/models 或免费源 HEAD）。
 *  各家探测互相独立，并发执行（结果顺序与供应商顺序一致）；逐家 5 秒超时截断，
 *  一家慢网关不拖住整页探测。外部 signal 取消时立刻中止所有在途请求。 */
async function probeAll(cfg, signal) {
  await ensureVendorCache()
  const vendors = buildVendors(cfg)
  const probeOne = async (v) => {
    if (signal?.aborted) throw abortReasonOf(signal)
    // 单家独立 5 秒超时；外部取消一起合入，取消立刻中止请求。
    const budget = AbortSignal.timeout(PROBE_PER_VENDOR_MS)
    const vSignal = signal ? AbortSignal.any([signal, budget]) : budget
    const key = v.free ? undefined : resolveKey(v, cfg)
    let available = false, verified = false, reason = '', models = v.models.filter((id) => !['video', 'other'].includes(enh.classifyMediaModel(id)))
    if (v.free) {
      // 探测不得触发真实生图：请求 /prompt/ 会占用 Pollinations 的
      // 1 张 / 45 秒全局窗口，并在查询状态时产生费用。
      // 此处仅做无副作用的 DNS 与主机可达性判断，可用性由 generate_image 验证。
      try {
        const probe = new URL(v.endpoint)
        const kind = await raceAbort(targetKind(normHost(probe.hostname)), vSignal)
        if (signal?.aborted) throw abortReasonOf(signal)
        available = kind === 'public'
        reason = available ? '免费源主机可达（生成时验证限流）' : `免费源主机不可达（${kind}）`
      } catch (e) {
        if (signal?.aborted) throw abortReasonOf(signal)
        reason = vSignal.aborted ? `免费源探测超时（${PROBE_PER_VENDOR_MS}ms）` : `免费源配置异常：${String(e?.message ?? e)}`
      }
    } else if (v.kind === 'workbuddy') {
      // WorkBuddy：token 来自插件 vault，模型读官方 /v3/config（不花积分）。
      const cred = vmgr.workbuddyCredential()
      if (cred === undefined) {
        available = false
        reason = '未登录 WorkBuddy（vault 里没有 token）'
      } else {
        let found
        try {
          found = await vmgr.fetchWorkbuddyImageModels(vSignal)
        } catch (e) {
          if (signal?.aborted) throw abortReasonOf(signal)
          found = { ok: false, reason: vSignal.aborted ? `探测超时（${PROBE_PER_VENDOR_MS}ms）` : String(e?.message ?? e) }
        }
        if (signal?.aborted) throw abortReasonOf(signal)
        if (found.ok) {
          available = true
          verified = true
          // 直连 /v2/images/generations 只展示 text-to-image；编辑模型由各自 edits 接口负责。
          const imgs = found.models.filter((m) => (m.tags || []).includes('text-to-image'))
          models = imgs.map((m) => m.id)
          reason = `官方 /v3/config：${models.length} 个图模型`
        } else {
          available = true
          models = v.models
          reason = `已登录，目录读取失败（${found.reason}），先用内置清单`
        }
      }
    } else if (!key) {
      reason = '未配置 API key'
    } else {
      // 鉴权探测：GET /models，不产生积分消耗。401 / 403 表示 key 无效或无权限，
      // 直接标记不可用，避免生成阶段逐个模型试错。
      // 优先使用 modelsUrl，缺失时按 endpoint 的 API 版本前缀推导。
      // 各网关的版本前缀不同（阿里云 /compatible-mode/v1、火山 /api/v3、TokenHub /v1），
      // 统一由 vendors.mjs 的推导函数处理，避免固定路径导致 404 被误判为可用。
      const probeUrl = v.modelsUrl || vmgr.modelsUrlFromEndpoint(v.endpoint, v.baseUrl) || ''
      if (probeUrl) {
        try {
          // 探测是只读快速查询：不重试（单家 5 秒截断已覆盖等待），避免重试把延迟叠上去。
          const r = await fetchRetry(probeUrl, { method: 'GET', headers: { authorization: `Bearer ${key}` } }, vSignal, { retries: 0 })
          if (signal?.aborted) throw abortReasonOf(signal)
          if (r.status === 401 || r.status === 403) {
            reason = `key 无效/已注销（HTTP ${r.status}）`
          } else if (r.ok) {
            available = true
            verified = true
            reason = 'key 有效（/models 鉴权通过）'
            if (cfg.autoDiscover !== false && v.modelsUrl) {
              models = await discoverModels(v, key, vSignal)
              if (signal?.aborted) throw abortReasonOf(signal)
              reason = `/models 通，发现 ${models.length} 个图模型`
            }
          } else if (r.status === 404 || r.status === 400 || r.status === 405) {
            // 网关无 /models 或形态不同：既不能判定可用，也不能判定失败。
            // 记为「未知」，由生成阶段验证。
            available = true
            reason = `无法确认（/models 返回 ${r.status}，生成时验证）`
          } else if (r.status === 429 || r.status >= 500) {
            // 限流与网关故障属于临时状态，不记为供应商失败。
            available = true
            reason = `网关临时异常（HTTP ${r.status}）`
          } else {
            available = true
            reason = `探测 HTTP ${r.status}（生成时验证）`
          }
        } catch (e) {
          if (signal?.aborted) throw abortReasonOf(signal)
          available = true
          reason = vSignal.aborted
            ? `探测超时（${PROBE_PER_VENDOR_MS}ms，生成时验证）`
            : `探测异常：${e.message}（生成时验证）`
        }
      } else {
        available = true
        reason = '有 key（生成时验证额度/可用性）'
      }
    }
    if (signal?.aborted) throw abortReasonOf(signal)
    return { key: v.key, kind: v.kind, label: v.label, available, verified, reason, model: v.model, models, videos: v.videos || [], free: !!v.free }
  }
  return Promise.all(vendors.map(probeOne))
}

// ---------------------------------------------------------------------------
// 探测结果缓存：status / models 只读查询默认读缓存立即返回，后台异步刷新；
// 显式 refresh=true 才同步等待重新探测。缓存带配置签名，供应商配置变化时自动失效。
// ---------------------------------------------------------------------------
let probeCache = null        // { at, signature, vendors }
let probeInflight = null     // 后台刷新中的 Promise（去重）
let probeLastBgAt = 0        // 上次后台刷新时刻（最小间隔）

function probeSignature(cfg) {
  try {
    return JSON.stringify({
      autoDiscover: cfg.autoDiscover !== false,
      vendors: buildVendors(cfg).map((v) => [
        v.key, v.kind, v.endpoint || '', v.baseUrl || '', v.modelsUrl || '',
        v.model || '', Array.isArray(v.models) ? v.models : [], v.free === true,
      ]),
    })
  } catch { return '' }
}

function probeMetaOf(cache, extra = {}) {
  if (!cache) {
    return { cached: false, cacheAt: null, cacheAgeMs: null, stale: false, refreshing: Boolean(probeInflight), ...extra }
  }
  const age = Math.max(0, Date.now() - cache.at)
  return {
    cached: true,
    cacheAt: new Date(cache.at).toISOString(),
    cacheAgeMs: age,
    stale: age > PROBE_TTL_MS,
    refreshing: Boolean(probeInflight),
    ...extra,
  }
}

function refreshProbeInBackground(cfg, signature) {
  if (probeInflight) return
  const now = Date.now()
  if (now - probeLastBgAt < PROBE_BG_MIN_INTERVAL_MS) return
  probeLastBgAt = now
  probeInflight = (async () => {
    try {
      const vendors = await probeAll(cfg, AbortSignal.timeout(PROBE_TOTAL_BUDGET_MS))
      probeCache = { at: Date.now(), signature, vendors }
    } catch { /* 后台刷新失败保留旧缓存 */ }
    finally { probeInflight = null }
  })()
}

/**
 * 只读查询的统一入口：
 *   - 有缓存且配置未变：立刻返回缓存（带 cacheAt / cacheAgeMs），并触发后台异步刷新；
 *   - refresh=true：同步等待一轮探测后返回新结果；
 *   - 首次（或配置变化）无缓存：同步探测一次，之后命中缓存秒回。
 */
async function readProbe(cfg, { refresh = false, signal } = {}) {
  const signature = probeSignature(cfg)
  if (refresh) {
    const vendors = await probeAll(cfg, signal)
    probeCache = { at: Date.now(), signature, vendors }
    probeLastBgAt = Date.now()
    return {
      vendors,
      meta: { cached: false, refreshed: true, cacheAt: new Date(probeCache.at).toISOString(), cacheAgeMs: 0, stale: false, refreshing: false },
    }
  }
  if (probeCache && probeCache.signature === signature) {
    refreshProbeInBackground(cfg, signature)
    return { vendors: probeCache.vendors, meta: probeMetaOf(probeCache) }
  }
  const vendors = await probeAll(cfg, signal)
  probeCache = { at: Date.now(), signature, vendors }
  probeLastBgAt = Date.now()
  return {
    vendors,
    meta: { cached: false, refreshed: true, cacheAt: new Date(probeCache.at).toISOString(), cacheAgeMs: 0, stale: false, refreshing: false },
  }
}

/**
 * 配置 models 里的模型别名表（"<通道>/<别名>" → 模型条目），按供应商取本
 * 通道的别名映射。解析口径与网页设置页 client.js 的 modelAliasRows 一致：
 *   - 通道 qwen 适用于所有 qwen-* 供应商，其余通道即供应商 key 本身；
 *   - 别名段为 default / model / label 的是「默认模型/显示名」条目，不是别名；
 *   - 条目可为字符串 id 或 { id, label }。
 */
function modelAliasesOf(cfg, vendor) {
  const out = new Map()
  const modelsCfg = unbox(cfg?.models, {}) || {}
  if (!modelsCfg || typeof modelsCfg !== 'object' || Array.isArray(modelsCfg)) return out
  const channels = vendor.key.startsWith('qwen') ? ['qwen', vendor.key] : [vendor.key]
  for (const [k, value] of Object.entries(modelsCfg)) {
    const slash = k.indexOf('/')
    if (slash <= 0) continue
    if (!channels.includes(k.slice(0, slash))) continue
    const alias = k.slice(slash + 1)
    if (alias === '' || alias === 'default' || alias === 'model' || alias === 'label') continue
    const id = typeof value === 'string' ? value.trim()
      : (value && typeof value === 'object' && typeof value.id === 'string' ? value.id.trim() : '')
    if (id) out.set(alias, id)
  }
  return out
}

/**
 * 只选定一个供应商/模型。auto 仅负责首次选择；提交失败后由调用方直接报错，
 * 把 alternatives 展示给用户确认，绝不自动换模型或再次提交计费请求。
 */
async function buildChain(cfg, provider, model, signal) {
  await ensureVendorCache()
  const vendors = buildVendors(cfg)
  let explicitProvider = Boolean(provider && provider !== 'auto')
  const qwenAlias = provider === 'qwen' ? new Set(['qwen-mm', 'qwen-wanx', 'qwen-oai']) : null
  let selected = explicitProvider ? vendors.filter((v) => v.key === provider || qwenAlias?.has(v.key)) : vendors
  const skipped = []
  const candidates = []
  if (explicitProvider && selected.length === 0) {
    if (provider === cfg?.defaultProvider) {
      // 配置里的默认供应商已被删除或停用：回退自动选择链，不要让此后
      // 每一次调用都死在「未知供应商」上。用户在本次调用里显式指定的
      // provider 不在此列，仍按未知供应商报错。
      skipped.push(`${provider}: 配置的默认供应商不存在或已停用，已回退自动选择`)
      explicitProvider = false
      selected = vendors
    } else {
      const empty = []
      empty.skipped = [`${provider}: 未知供应商（当前列表：${vendors.map((v) => v.key).join(', ') || '空'}）`]
      return empty
    }
  }
  for (const v of selected) {
    const key = v.free ? undefined : resolveKey(v, cfg)
    if (!v.free && !key) {
      skipped.push(`${v.key}: 缺 key（${(v.keyNames || []).join('/') || '未配置 keyEnv'}）`)
      continue
    }
    if (v.key.startsWith('qwen') && v.modelsUrl && !(await checkKey(v, key, signal))) {
      skipped.push(`${v.key}: key 鉴权失败`)
      continue
    }
    let models = v.models
    if (v.kind === 'workbuddy') {
      const found = await vmgr.fetchWorkbuddyImageModels(signal)
      if (found.ok) {
        const live = found.models.filter((m) => (m.tags || []).includes('text-to-image')).map((m) => m.id)
        if (live.length) models = live
      }
    } else if (cfg.autoDiscover !== false && v.modelsUrl) {
      models = await discoverModels(v, key, signal)
    }
    // 模型别名解析：入参 model 命中配置里的别名时换成真实 id 再匹配。
    // model 本身已是该供应商的真实 id（或默认模型）时 id 优先，不改写。
    let effectiveModel = model
    if (model && v.model !== model && !models.includes(model)) {
      const aliased = modelAliasesOf(cfg, v).get(model)
      if (aliased) effectiveModel = aliased
    }
    if (effectiveModel && !explicitProvider && v.model !== effectiveModel && !models.includes(effectiveModel)) {
      skipped.push(`${v.key}: 未声明模型 ${effectiveModel}`)
      continue
    }
    // 显式 model 永远原样发送；未指定时才从该供应商的图片清单里选默认模型。
    const imageModels = models.filter((id) => !['video', 'other'].includes(enh.classifyMediaModel(id)))
    if (effectiveModel && ['video', 'other'].includes(enh.classifyMediaModel(effectiveModel))) {
      skipped.push(`${v.key}: ${effectiveModel} 不是图片模型`)
      continue
    }
    const defaultModel = !['video', 'other'].includes(enh.classifyMediaModel(v.model)) ? v.model : undefined
    const chosen = effectiveModel || defaultModel || imageModels[0]
    if (!chosen) { skipped.push(`${v.key}: 没有可选模型`); continue }
    candidates.push({ vendor: v, model: chosen, key })
    // 只保留一个候选；后续供应商仅作为用户确认后的 alternatives。
    break
  }
  const result = candidates.slice(0, 1)
  result.skipped = skipped
  result.alternatives = vendors
    .filter((v) => v.key !== result[0]?.vendor.key)
    .flatMap((v) => (v.models?.length ? v.models : [v.model]).filter((m) => !['video', 'other'].includes(enh.classifyMediaModel(m))).slice(0, 3).map((m) => ({ provider: v.key, model: m })))
    .filter((x) => x.model && !(x.provider === provider && x.model === model))
    .slice(0, 12)
  result.autoSelected = !explicitProvider && result.length > 0
  return result
}

/** key 有效性缓存：{keyHash: {ok, at}}，5 分钟。GET /models 不花积分。 */
const keyCheckCache = new Map()
async function checkKey(vendor, key, signal) {
  const ck = `${vendor.key}:${key.slice(-8)}`
  const hit = keyCheckCache.get(ck)
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.ok
  let ok = true
  try {
    const r = await fetchRetry(vendor.modelsUrl, { method: 'GET', headers: { authorization: `Bearer ${key}` } }, signal)
    ok = r.status !== 401 && r.status !== 403
  } catch { ok = true } // 网络问题留给生成时验证
  keyCheckCache.set(ck, { ok, at: Date.now() })
  return ok
}

/** Pollinations 免费源全局串行队列：保证两次请求间隔不少于 46 秒。 */
let pollLock = Promise.resolve()
let pollLastAt = 0
function pollinationsQueue(fn) {
  const run = pollLock.then(async () => {
    const wait = 46_000 - (Date.now() - pollLastAt)
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    try { return await fn() } finally { pollLastAt = Date.now() }
  })
  pollLock = run.catch(() => {})
  return run
}

/** 参考图只接受 URL、合法 data URI，以及明确允许目录里的真实图片。 */
async function refToImageArg(ref) {
  const text = typeof ref === 'string' ? ref.trim() : ''
  if (text === '') return undefined
  if (/^https?:\/\//iu.test(text)) {
    const u = new URL(text)
    if (u.username || u.password) throw new Error('参考图 URL 不允许携带用户信息')
    return u.href
  }
  if (text.startsWith('data:')) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/\s]*={0,2})$/iu.exec(text)
    if (!m) throw new Error('参考图 data URI 仅支持 PNG/JPEG/WebP base64')
    if (m[2].length > 8 * 1024 * 1024) throw new Error('参考图超过 6MB，先压一下再传')
    const buf = Buffer.from(m[2], 'base64')
    if (buf.byteLength > 6 * 1024 * 1024 || strictType(buf) !== m[1].toLowerCase()) throw new Error('参考图内容与声明格式不一致')
    return `data:${m[1].toLowerCase()};base64,${buf.toString('base64')}`
  }
  const file = await allowedLocalFile(text)
  const info = await stat(file)
  if (info.size > 6 * 1024 * 1024) throw new Error('参考图超过 6MB，先压一下再传')
  const buf = await readFile(file)
  const mime = strictType(buf)
  if (!mime) throw new Error('参考图不是有效的 PNG/JPEG/WebP')
  return `data:${mime};base64,${buf.toString('base64')}`
}

/**
 * 本地文件入参的允许根校验（参考图与参考视频/音频共用），返回真实路径。
 * 允许根：宿主声明的工作区（DSH_WORKSPACE，有值才加）优先，其后是历史
 * 约定的 ~/workspace、手机存储与宿主附件目录。旧实现只认 ~/workspace，
 * 宿主把工作区放在别处时本地素材会被误拒。
 */
async function allowedLocalFile(text, label = '参考图') {
  const candidate = resolve(text)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const roots = [join(homedir(), 'workspace'), '/sdcard', join(home, 'cache', 'attachments'), join(home, 'dsh-go', 'attachments'), join(home, 'attachments')]
  if (process.env.DSH_WORKSPACE) roots.unshift(process.env.DSH_WORKSPACE)
  const file = await realpath(candidate)
  let allowed = false
  for (const root of roots) {
    try {
      const base = await realpath(root)
      const rel = relative(base, file)
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) { allowed = true; break }
    } catch { /* 不存在的允许目录直接略过 */ }
  }
  if (!allowed) throw new Error(`${label}路径须位于工作区、手机存储或宿主附件目录`)
  const info = await stat(file)
  if (!info.isFile()) throw new Error(`${label}不是普通文件`)
  return file
}

/** 参考视频 / 音频的扩展名 → MIME，与桥接插件的 REFERENCE_MEDIA_MIME 同一张表。 */
const REFERENCE_MEDIA_MIME = {
  video: { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' },
  audio: { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg' },
}

/**
 * 把参考视频 / 音频规整成上游收的形态，与桥接 workbuddy_draw_video 的
 * resolveReferenceMedia 同口径：http(s) URL 原样传（视频动辄几十 MB，
 * 下载再编码只会让请求体膨胀）；data URL 校验前缀（data:video/* 或
 * data:audio/* 且带 base64）后原样传；本地路径 / file:// 先过与参考图
 * 相同的允许根校验，再按扩展名定 MIME 读成 data URL。读不到、扩展名
 * 不认识、空文件都在提交前报错，不花积分。
 */
async function refToMediaArg(ref, kind) {
  const text = typeof ref === 'string' ? ref.trim() : ''
  const label = kind === 'video' ? '参考视频' : '参考音频'
  if (text === '') throw new Error(`generate_video: ${label}不能为空字符串`)
  if (/^https?:\/\//iu.test(text)) {
    const u = new URL(text)
    if (u.username || u.password) throw new Error(`${label} URL 不允许携带用户信息`)
    return u.href
  }
  if (text.startsWith('data:')) {
    if (!text.startsWith(`data:${kind}/`) || !text.includes(';base64,')) throw new Error(`generate_video: ${label}的 data URL 格式不对（需要 data:${kind}/*;base64,...）`)
    return text
  }
  const rawPath = text.startsWith('file:') ? fileURLToPath(text) : text
  const dot = rawPath.lastIndexOf('.')
  const extension = dot === -1 ? '' : rawPath.slice(dot).toLowerCase()
  const mime = REFERENCE_MEDIA_MIME[kind][extension]
  if (mime === undefined) throw new Error(`generate_video: ${label}的文件类型不认识（${extension || '没有扩展名'}），支持 ${Object.keys(REFERENCE_MEDIA_MIME[kind]).join(' / ')}`)
  const file = await allowedLocalFile(rawPath, label)
  const buf = await readFile(file)
  if (buf.byteLength === 0) throw new Error(`generate_video: ${label}是空文件：${file}`)
  return `data:${mime};base64,${buf.toString('base64')}`
}

/**
 * 工具的参考素材数组参数：字符串数组；单个字符串等价于单元素数组；
 * undefined/null/空数组 → 未提供。元素类型不对直接报错，不静默丢弃——
 * 与桥接 asReferenceList 同口径。
 */
function asRefList(value, name) {
  if (value === undefined || value === null) return undefined
  const items = typeof value === 'string' ? [value] : value
  if (!Array.isArray(items)) throw new Error(`generate_video: 参数 ${name} 必须是字符串数组（或单个字符串）`)
  const out = []
  for (const item of items) {
    if (typeof item !== 'string' || item.trim() === '') throw new Error(`generate_video: ${name} 的每一项都必须是非空字符串（本地路径 / file:// / http(s) URL / data URL）`)
    out.push(item.trim())
  }
  return out.length ? out : undefined
}

/** 把宽高裁进供应商上限（边长与总像素），并取偶数。 */
function fitImageSize(w, h, maxEdge, maxPixels) {
  const s = Math.min(1, maxEdge / Math.max(w, h), Math.sqrt(maxPixels / (w * h)))
  return [Math.max(2, Math.round((w * s) / 2) * 2), Math.max(2, Math.round((h * s) / 2) * 2)]
}
/** 清晰度档位 → [最长边, 总像素] 上限。 */
const QUALITY_TIERS = {
  standard: [1536, 1048576],   // 标准 ~1MP
  high: [2048, 2359296],       // 高清 ~2.3MP
  ultra: [2560, 4194304],      // 超清 ~4.2MP
  max: [4096, 8388608],        // 最大 ~8.4MP
}
const DEFAULT_QUALITY = 'ultra'
function qualityTier(q) {
  return QUALITY_TIERS[String(q || '').toLowerCase()] || QUALITY_TIERS[DEFAULT_QUALITY]
}
/**
 * 运行时学到的真实上限（键 `vendor/model`）。
 * 上游回「尺寸不支持」时把面积往下降一档，下一次直接夹紧——不写盘：
 * 宁可每次重启重新试一次，也不把一次偶然的 400 变成永久上限。
 */
const learnedMaxPixels = new Map()
function learnedCapOf(vendor, model) {
  const v = learnedMaxPixels.get(`${vendor?.key ?? ''}/${model ?? ''}`)
  return Number.isFinite(v) && v > 0 ? v : undefined
}
function noteLearnedCap(vendor, model, pixels) {
  const px = Number(pixels)
  if (!Number.isFinite(px) || px <= 0) return
  const key = `${vendor?.key ?? ''}/${model ?? ''}`
  const prev = learnedMaxPixels.get(key)
  if (!Number.isFinite(prev) || px < prev) learnedMaxPixels.set(key, Math.floor(px))
}
/** 只把「尺寸/分辨率不被接受」当成可降级的错误；别的错误原样抛出，不猜。 */
function isSizeRejection(status, text) {
  if (status !== 400 && status !== 422) return false
  return /size|resolution|dimension|width|height|像素|尺寸|分辨率/iu.test(String(text || ''))
}
function pixelsOf(sizeStr) {
  const m = /^(\d{2,5})[xX*×](\d{2,5})$/u.exec(String(sizeStr || '').trim())
  return m ? Number(m[1]) * Number(m[2]) : undefined
}

/** 供应商允许的输出上限：内置 WorkBuddy，其余读供应商配置的 maxEdge/maxPixels。 */
function vendorCaps(vendor, model) {
  if (vendor.kind === 'workbuddy') {
    // 2026-12-09 实测（hunyuan-image-alpha 与 hunyuan-image-v3.0-art 都试过）：
    // 单边 2496、总像素 4.19MP 可出（1672x2508 → 1664x2496、2048x2048 OK），
    // 6.29MP（2048x3072）被上游 400 拒；旧值把 v3 家族卡在 1MP，导致一律被压成 836x1254。
    return [4096, 4194304]
  }
  // Trae/Ark 的区间是 [3686400, 16777216] 像素：上限放到 16.7MP，下限在
  // resolveTraeImageSize 里补（这里的位置不够放「只许更大」这条规则）。
  if (vendor.kind === 'trae') return [4096, 16777216]
  const hasE = Number.isFinite(Number(vendor.maxEdge)) && Number(vendor.maxEdge) >= 256
  const hasP = Number.isFinite(Number(vendor.maxPixels)) && Number(vendor.maxPixels) >= 65536
  if (!hasE && !hasP) return null
  const e = hasE ? Number(vendor.maxEdge) : 4096
  const px = hasP ? Number(vendor.maxPixels) : e * e
  return [e, px]
}
function sizeSepOf(vendor) {
  if (vendor.sizeSep) return vendor.sizeSep
  return vendor.kind === 'mm' || vendor.kind === 'wanx' ? '*' : 'x'
}
/**
 * 统一算尺寸：显式 size 优先；有上限的供应商按「清晰度档位 ∩ 供应商上限」吃满；
 * 没有上限的通道保持原来的画幅预设（避免给不认任意尺寸的接口抛 400）。
 */
function resolveSize(aspect, sizeArg, vendor, model, quality) {
  const sep = sizeSepOf(vendor)
  const caps = vendorCaps(vendor, model)
  const [qEdge, qPixels] = qualityTier(quality)
  const learned = caps ? learnedCapOf(vendor, model) : undefined
  const maxEdge = caps ? Math.min(caps[0], qEdge) : 0
  const rawMaxPixels = caps ? Math.min(caps[1], qPixels) : 0
  const maxPixels = learned === undefined ? rawMaxPixels : Math.min(rawMaxPixels, learned)
  const explicit = /^(\d{2,5})[xX*×](\d{2,5})$/u.exec(String(sizeArg || '').trim())
  if (explicit) {
    const w = Number(explicit[1]), h = Number(explicit[2])
    const [fw, fh] = caps ? fitImageSize(w, h, caps[0], maxPixels) : [w, h]
    return `${fw}${sep}${fh}`
  }
  if (!caps) {
    const [w, h] = enh.sizeFor(aspect, 'x').split('x').map(Number)
    return `${w}${sep}${h}`
  }
  const [bw, bh] = enh.sizeFor(aspect, 'x').split('x').map(Number)
  const ratio = bw / bh
  let hh = Math.sqrt(maxPixels / ratio)
  let ww = hh * ratio
  if (ww > maxEdge) { ww = maxEdge; hh = ww / ratio }
  if (hh > maxEdge) { hh = maxEdge; ww = hh * ratio }
  return `${Math.max(2, Math.round(ww / 2) * 2)}${sep}${Math.max(2, Math.round(hh / 2) * 2)}`
}

/**
 * Trae/Ark 只认 [3686400, 16777216] 像素的尺寸（或 2k/3k/4k 预设名）。
 *
 * 画师的通用算尺寸只保证「不超过上限」，不会保证「够大」：2560x1097 这种
 * 21:9 只有 2.8MP，直接发过去会被上游拒掉。所以这里按画幅等比放大到下限，
 * 再等比缩小回上限，取偶数边长——比例不变，只是分辨率落在允许区间里。
 */
const TRAE_MIN_PIXELS = 3686400
const TRAE_MAX_PIXELS = 16777216
function resolveTraeImageSize(w, h) {
  const width = Number.isFinite(w) && w > 0 ? w : 2048
  const height = Number.isFinite(h) && h > 0 ? h : 2048
  const px = width * height
  let s = 1
  if (px < TRAE_MIN_PIXELS) s = Math.sqrt(TRAE_MIN_PIXELS / px) * 1.002
  else if (px > TRAE_MAX_PIXELS) s = Math.sqrt(TRAE_MAX_PIXELS / px)
  const rw = Math.max(2, Math.ceil((width * s) / 2) * 2)
  const rh = Math.max(2, Math.ceil((height * s) / 2) * 2)
  return `${rw}x${rh}`
}

/** 先写临时文件再改名，避免中断后留下半个图片/视频。 */
async function writeFileAtomic(path, data) {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, data)
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

async function generateOne(c, { prompt, aspect, signal, timeoutMs, image, images, seed, size, quality }) {
  const sz = resolveSize(aspect, size, c.vendor, c.model, quality)
  const { vendor, model, key } = c
  const sig = signal ?? AbortSignal.timeout(timeoutMs || 120_000)
  if (vendor.kind === 'mm') {
    const req = enh.buildRequest(vendor, { prompt, aspect, model, image, seed, size: sz })
    const h = { ...req.headers }; if (key) h.authorization = `Bearer ${key}`
    const r = await fetchRetry(req.endpoint, { method: 'POST', headers: h, body: JSON.stringify(req.body) }, sig)
    return decodeResponse(r, `${vendor.key}/${model}`, sig)
  }
  if (vendor.kind === 'wanx') {
    const wp = { size: sz, n: 1 }
    if (Number.isInteger(seed)) wp.seed = seed
    const body = { model, input: { prompt }, parameters: wp }
    const h = { 'content-type': 'application/json', 'x-dashscope-async': 'enable' }; if (key) h.authorization = `Bearer ${key}`
    const sub = await fetchRetry(vendor.endpoint, { method: 'POST', headers: h, body: JSON.stringify(body) }, sig)
    if (!sub.ok) throw new Error(`[imagegen] ${vendor.key} 提交失败 (HTTP ${sub.status}): ${await errorDetail(sub)}`)
    const j = await readJson(sub, `${vendor.key} 提交`)
    const tid = j?.output?.task_id
    if (!tid) throw new Error(`[imagegen] ${vendor.key} 无 task_id: ${JSON.stringify(j).slice(0, 160)}`)
    try {
      for (let i = 0; i < 20; i++) {
        await sleep(3000, sig)
        const g = await fetchRetry(`https://${vendor.host}${WANX_POLL}${tid}`, { method: 'GET', headers: key ? { authorization: `Bearer ${key}` } : {} }, sig)
        if (!g.ok) throw new Error(`[imagegen] ${vendor.key} 轮询 ${tid} HTTP ${g.status}: ${await errorDetail(g)}`)
        const p = await readJson(g, `${vendor.key} 轮询 ${tid}`)
        const st = p?.output?.task_status
        if (st === 'SUCCEEDED') {
          const url = p.output.results?.[0]?.url
          if (!url) throw new Error(`[imagegen] ${vendor.key} 成功但无图片 URL`)
          return [await materialize({ url, allowPrivate: false }, `${vendor.key}/${model}`, sig)]
        }
        if (st === 'FAILED') throw new Error(`[imagegen] ${vendor.key} 任务失败`)
      }
      throw new Error('轮询超时')
    } catch (e) {
      throw new Error(`[imagegen] ${vendor.key} 任务 ${tid} 未重新提交；${String(e?.message ?? e)}`)
    }
  }
  if (vendor.kind === 'gen-task') {
    // TokenHub 风格：提交异步任务拿 task_id，再轮询到 succeeded 取 result_urls。
    const root = (vendor.baseUrl || '').replace(/\/v1\/?$/u, '').replace(/\/$/u, '')
    const h = { 'content-type': 'application/json' }; if (key) h.authorization = `Bearer ${key}`
    const body = { model, prompt, size: sz, n: 1 }
    if (Number.isInteger(seed)) body.seed = seed
    if (typeof image === 'string' && image !== '') body.image = image
    const sub = await fetchRetry(`${root}${GENTASK_SUBMIT}`, { method: 'POST', headers: h, body: JSON.stringify(body) }, sig)
    if (!sub.ok) throw new Error(`[imagegen] ${vendor.key} 提交失败 (HTTP ${sub.status}): ${await errorDetail(sub)}`)
    const subJson = await readJson(sub, `${vendor.key} 提交`)
    const tid = subJson?.data?.task_id
    if (!tid) throw new Error(`[imagegen] ${vendor.key} 无 task_id: ${JSON.stringify(subJson).slice(0, 160)}`)
    try {
      for (let i = 0; i < 40; i++) {
        await sleep(3000, sig)
        const g = await fetchRetry(`${root}${GENTASK_POLL}${tid}`, { method: 'GET', headers: key ? { authorization: `Bearer ${key}` } : {} }, sig)
        if (!g.ok) throw new Error(`[imagegen] ${vendor.key} 轮询 ${tid} HTTP ${g.status}: ${await errorDetail(g)}`)
        const p = await readJson(g, `${vendor.key} 轮询 ${tid}`)
        const d = p?.data || p
        const st = String(d?.status || '').toLowerCase()
        if (st === 'succeeded' || st === 'success') {
          const url = d.result_urls?.[0] || d.result_url || d.url
          if (!url) throw new Error(`[imagegen] ${vendor.key} 成功但无图片 URL`)
          return [await materialize({ url, allowPrivate: false }, `${vendor.key}/${model}`, sig)]
        }
        if (st === 'failed' || st === 'error') throw new Error(`[imagegen] ${vendor.key} 任务失败: ${JSON.stringify(d).slice(0, 160)}`)
      }
      throw new Error('轮询超时')
    } catch (e) {
      throw new Error(`[imagegen] ${vendor.key} 任务 ${tid} 未重新提交；${String(e?.message ?? e)}`)
    }
  }
  if (vendor.kind === 'pollinations') {
    // GET 在这里也是生成操作：只发一次，限流时报告等待时间，不自动重发。
    return pollinationsQueue(async () => {
      const req = enh.buildRequest(vendor, { prompt, aspect, model, seed, size: sz })
      const r = await fetchRetry(req.endpoint, { method: 'GET' }, sig, { retries: 0 })
      if (!r.ok) throw new Error(`[imagegen] ${vendor.key} 请求失败 (HTTP ${r.status}): ${await errorDetail(r)}；未自动重试`)
      return decodeResponse(r, `${vendor.key}/${model}`, sig)
    })
  }
  if (vendor.kind === 'workbuddy') {
    // WorkBuddy 官方生图：POST /v2/images/generations（改图走 /v2/images/edits），响应 {code:0,data:{data:[{url}],usage:{credit}}}。
    // token 取插件 vault；实测上限 4096 边长 / 4194304 像素，超了等比缩。
    const cred = vmgr.workbuddyCredential()
    if (cred === undefined) throw new Error('[imagegen] WorkBuddy 未登录：vault 里没有可用 token')
    const base = cred.region === 'global' ? 'https://www.workbuddy.ai' : 'https://copilot.tencent.com'
    const [w, h] = sz.split('x').map(Number)
    const headers = {
      'content-type': 'application/json', accept: 'application/json',
      authorization: `Bearer ${cred.token}`, 'user-agent': 'WorkBuddy/5.36.1', 'x-product': 'WorkBuddy',
    }
    if (cred.uid) headers['x-user-id'] = cred.uid
    if (cred.domain) headers['x-domain'] = cred.domain
    // 改图：带 image / images 入参时改走 /v2/images/edits（与桥接
    // workbuddy_draw_image 同一端点、同一套凭据），请求体带 image 数组
    // （单图也是单元素数组，与桥接 buildEditBody 一致，多图改图把全部
    // 参考图都放进去）。上游只认 data URL：本地文件与 data URI 参考图经
    // refToImageArg 已是 data URL，http(s) 参考图先下载再转。
    const refInputs = Array.isArray(images) && images.length ? images : (typeof image === 'string' && image !== '' ? [image] : [])
    const editImages = []
    for (const ref of refInputs) {
      if (ref.startsWith('data:')) editImages.push(ref)
      else {
        const m = await materialize({ url: ref, allowPrivate: false }, `workbuddy/${model}`, sig)
        editImages.push(`data:${m.mediaType};base64,${Buffer.from(m.data).toString('base64')}`)
      }
    }
    const endpoint = editImages.length ? `${base}/v2/images/edits` : `${base}/v2/images/generations`
    // 尺寸上限不写死：先发用户要的，上游说「尺寸不支持」才降到 1024x1024 重试一次，
    // 并把更小的上限记下来供后续调用夹紧（4.19MP 实测可出，6.29MP 会被拒）。
    const sizeLadder = [`${w}x${h}`, '1024x1024']
    let r, j
    for (let i = 0; i < sizeLadder.length; i++) {
      const body = { model: model || vendor.model, prompt: String(prompt || '').trim(), size: sizeLadder[i], n: 1 }
      if (Number.isInteger(seed)) body.seed = seed
      if (editImages.length) body.image = editImages
      r = await fetchRetry(endpoint, { method: 'POST', headers, body: JSON.stringify(body) }, sig)
      j = undefined
      if (r.ok) {
        j = await readJson(r, `workbuddy/${model}`)
        if (j?.code === undefined || j.code === 0) break
      }
      const detail = r.ok ? String(j?.msg || j?.message || '') : await errorDetail(r)
      if (i + 1 >= sizeLadder.length || !isSizeRejection(r.ok ? 400 : r.status, detail)) {
        if (!r.ok) throw new Error(`[imagegen] workbuddy/${model} 请求失败 (HTTP ${r.status}): ${detail}`)
        break
      }
      noteLearnedCap(vendor, model, (pixelsOf(sizeLadder[i]) ?? 1048576) / 2)
    }
    if (!r.ok) throw new Error(`[imagegen] workbuddy/${model} 请求失败 (HTTP ${r.status}): ${await errorDetail(r)}`)
    if (j?.code !== undefined && j.code !== 0) throw new Error(`[imagegen] workbuddy/${model} 上游错误 code ${j.code}: ${JSON.stringify(j).slice(0, 200)}`)
    const items = Array.isArray(j?.data?.data) ? j.data.data : []
    // 与桥接的应答解析一致：url 与 b64_json 两种结果形态都认（非混元模型走 b64）。
    const parts = items.map((e) => {
      if (typeof e?.url === 'string' && /^https?:/iu.test(e.url)) return { url: e.url, allowPrivate: false }
      if (typeof e?.b64_json === 'string' && e.b64_json) return { b64: e.b64_json }
      return undefined
    }).filter(Boolean)
    if (parts.length === 0) throw new Error(`[imagegen] workbuddy/${model} 响应无图片: ${JSON.stringify(j).slice(0, 240)}`)
    const imgs = await Promise.all(parts.map((p) => materialize(p, `workbuddy/${model}`, sig)))
    // 积分汇报：响应里的 usage.credit 是本轮真实消耗。挂到返回数组上供
    // generate_image 汇总播报；上游没给 usage 时不挂，绝不估算数字。
    const credit = Number(j?.usage?.credit)
    if (Number.isFinite(credit)) imgs.credit = credit
    return imgs
  }
  if (vendor.kind === 'trae') {
    // Trae 客户端生图（与 SOLO 共用 /api/ide/v1/tool_text_to_image）：
    //   ① POST {prompt, image_size} → {code:0, message:'success', uri}
    //   ② POST /api/ide/v1/get_resource_url {uri_list:[uri]} → url_map[uri] 签名地址
    //   ③ GET 签名地址拿字节（只换地址，不重新画图，不重复计费）
    // 尺寸只接受 2k/3k/4k 等预设名，或 宽x高 且总像素 ∈ [3686400, 16777216]。
    const cred = vmgr.traeCredential()
    if (cred === undefined) throw new Error('[imagegen] Trae 未登录：~/.dsh/.trae-auth.<region>.json 里没有可用 token（先在 Trae 插件登录）')
    if (cred.expired) throw new Error('[imagegen] Trae 登录已过期：token 已失效，请先在 Trae 插件重新登录后再生成')
    const base = vmgr.traeImageBase(cred.region)
    const headers = vmgr.traeHeadersOf(cred)
    const [tw, th] = sz.split(sizeSepOf(vendor)).map(Number)
    // watermark:false 是 Ark 原生参数（默认 true，右下角烧「AI生成」角标）。
    // 2026-12-08 实测该端点接受并生效：同一句提示词带 watermark:false 出图无角标。
    // seed 尽力而为（实测该端点接受）。尺寸只认 2k/3k/4k 预设或 [3686400,16777216]
    // 像素：先按用户要的算，上游说「尺寸不支持」时降到 2k 预设重试一次并记住更小的上限。
    const sizeLadder = [resolveTraeImageSize(tw, th), '2k']
    let r, j
    for (let i = 0; i < sizeLadder.length; i++) {
      const body = { prompt: String(prompt || '').trim(), image_size: sizeLadder[i], watermark: false }
      if (Number.isInteger(seed)) body.seed = seed
      r = await fetchRetry(`${base}/api/ide/v1/tool_text_to_image`, { method: 'POST', headers, body: JSON.stringify(body) }, sig)
      if (r.ok) {
        j = await readJson(r, `trae/${model}`)
        const badSize = j?.code !== undefined && j.code !== 0 && isSizeRejection(400, j.message)
        if (!badSize) break
      } else {
        const detail = await errorDetail(r)
        if (i + 1 >= sizeLadder.length || !isSizeRejection(r.status, detail)) {
          throw new Error(`[imagegen] trae/${model} 请求失败 (HTTP ${r.status}): ${detail}`)
        }
        noteLearnedCap(vendor, model, (pixelsOf(sizeLadder[i]) ?? TRAE_MIN_PIXELS * 2) / 2)
        continue
      }
      noteLearnedCap(vendor, model, (pixelsOf(sizeLadder[i]) ?? TRAE_MIN_PIXELS * 2) / 2)
    }
    if (!r.ok) throw new Error(`[imagegen] trae/${model} 请求失败 (HTTP ${r.status})`)
    if (j?.code !== undefined && j.code !== 0) throw new Error(`[imagegen] trae/${model} 上游错误 code ${j.code}: ${String(j.message || JSON.stringify(j)).slice(0, 200)}`)
    const uri = typeof j?.uri === 'string' ? j.uri.trim() : ''
    if (!uri) throw new Error(`[imagegen] trae/${model} 响应里没有图片 uri: ${JSON.stringify(j).slice(0, 240)}`)
    const rq = await fetchRetry(`${base}/api/ide/v1/get_resource_url`, { method: 'POST', headers, body: JSON.stringify({ uri_list: [uri] }) }, sig)
    if (!rq.ok) throw new Error(`[imagegen] trae/${model} 图片已生成且已计费，但换签名地址失败 (HTTP ${rq.status}): ${await errorDetail(rq)}；对象 key ${uri}`)
    const rj = await readJson(rq, `trae/${model} 换签名地址`)
    const signed = (rj && typeof rj.url_map === 'object' && rj.url_map !== null) ? rj.url_map[uri] : undefined
    if (typeof signed !== 'string' || signed.trim() === '') {
      throw new Error(`[imagegen] trae/${model} 图片已生成且已计费，但 url_map 里没有这个 key：${uri}`)
    }
    return [await materialize({ url: signed.trim(), allowPrivate: false }, `trae/${model}`, sig)]
  }
  // openai 兼容
  const req = enh.buildRequest(vendor, { prompt, aspect, model, image, seed, size: sz })
  const h = { ...req.headers }; if (key) h.authorization = `Bearer ${key}`
  const r = await fetchRetry(req.endpoint, { method: 'POST', headers: h, body: JSON.stringify(req.body) }, sig)
  return decodeResponse(r, `${vendor.key}/${model}`, sig)
}


// ---------------------------------------------------------------------------
// 语音合成（Edge TTS）：免费、无需 key，走本机 python3 -m edge_tts。
// ---------------------------------------------------------------------------
const AUDIO_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温柔女声' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼女声' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 阳光男声' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 沉稳男声' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 播音男声' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 东北女声' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻 · 台湾女声' },
  { id: 'en-US-AriaNeural', name: 'Aria · English female' },
]
/** 调 edge-tts 合成一段 mp3；失败抛错，附带 stderr 尾巴便于定位。 */
function runEdgeTts({ text, voice, rate, volume, out, signal }) {
  return new Promise((resolve, reject) => {
    const argv = ['-m', 'edge_tts', '--voice', voice, '--text', text, '--write-media', out]
    if (rate) argv.push(`--rate=${rate}`)
    if (volume) argv.push(`--volume=${volume}`)
    const p = spawn('python3', argv, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    let done = false
    const finish = (fn, arg) => { if (done) return; done = true; clearTimeout(timer); fn(arg) }
    const timer = setTimeout(() => { try { p.kill('SIGKILL') } catch {} ; finish(reject, new Error('generate_audio: edge-tts 超时（120s）')) }, 120_000)
    if (signal) signal.addEventListener('abort', () => { try { p.kill('SIGKILL') } catch {} ; finish(reject, new Error('generate_audio: 已取消')) })
    p.stderr.on('data', (d) => { err += String(d) })
    p.on('error', (e) => finish(reject, new Error(`generate_audio: 启动 edge-tts 失败（要装 python3 与 pip install edge-tts）：${e.message}`)))
    p.on('close', (code) => {
      if (code === 0) finish(resolve)
      else finish(reject, new Error(`generate_audio: edge-tts 退出码 ${code}${err ? '：' + err.slice(-200) : ''}`))
    })
  })
}

// ---------------------------------------------------------------------------
// 通用视频生成：OpenAI 风格异步 /v1/videos（Sora 协议）。
// nachoneko 的 MiniMax-H3 就走这条：POST /v1/videos → 轮询 → 取 mp4。
// ---------------------------------------------------------------------------
const VIDEO_NAME_RE = /(minimax.?h3|hailuo|kling|veo|sora|t2v|i2v|video)/iu
const VIDEO_SIZES = { '9:16': '720x1280', '16:9': '1280x720', '1:1': '1024x1024' }
function videoRootOf(vendor) {
  const base = String(vendor.baseUrl || '').replace(/\/+$/u, '')
  if (!base) throw new Error('generate_video: 该供应商缺少 baseUrl')
  return /\/v1$/u.test(base) ? base : `${base}/v1`
}
/**
 * 火山方舟（宿主池里的 ark 供应商）的视频通道。
 *
 * 方舟与 OpenAI 兼容网关的形态不同：
 *   提交  POST {base}/contents/generations/tasks   { model, content[], ratio, duration, resolution, watermark }
 *   轮询  GET  {base}/contents/generations/tasks/{id} → { status, content: { video_url } }
 * 首帧图生视频就是在 content 里多一项 { type: 'image_url', image_url: { url }, role: 'first_frame' }，
 * url 支持公网地址与 data:image/...;base64（单张 < 30MB）。
 * 时长按官方区间：Seedance 2.x 为 4–15 秒、1.5 pro 为 4–12 秒，越界上游会拒。
 */
const ARK_VIDEO_HOST = /(?:^|\.)ark\.[a-z0-9-]+\.volces\.com$/iu
function arkVideoRoot(vendor) {
  const base = String(vendor.baseUrl || '').replace(/\/+$/u, '')
  if (!base) throw new Error('generate_video: 该供应商缺少 baseUrl')
  return /\/v1$/u.test(base) ? base.replace(/\/v1$/u, '') : base
}
function isArkVideoVendor(vendor) {
  try { return ARK_VIDEO_HOST.test(new URL(arkVideoRoot(vendor)).hostname) } catch { return false }
}
function arkResolution(raw) {
  const text = String(raw || '').trim().toLowerCase()
  return /^(?:480|540|720|1080)p$/u.test(text) ? text : undefined
}

async function generateArkVideoOne({ vendor, model, key, prompt, seconds, ratio, resolution, image, signal, store, path, taskId, timeoutMs, download, pollMs = 6000 }) {
  const root = arkVideoRoot(vendor)
  const tasks = `${root}/contents/generations/tasks`
  const headers = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'dsh-go-imagegen/0.7' }
  if (key) headers.authorization = `Bearer ${key}`
  let id = String(taskId || '').trim()
  if (!id) {
    const content = []
    if (typeof prompt === 'string' && prompt.trim() !== '') content.push({ type: 'text', text: prompt.trim() })
    if (typeof image === 'string' && image !== '') content.push({ type: 'image_url', image_url: { url: image }, role: 'first_frame' })
    if (content.length === 0) throw new Error('generate_video: 火山方舟文生视频需要 prompt')
    const body = { model, content }
    // 方舟规定：首帧 / 首尾帧生成时输出比例跟随首帧图，body 里再传 ratio 会 400
    // （InvalidParameter.TaskTypeConstraint）。所以有图就不传，只给文生视频传。
    if (ratio && !image) body.ratio = ratio
    if (Number.isFinite(Number(seconds))) body.duration = Number(seconds)
    if (resolution) body.resolution = resolution
    body.watermark = false
    const sub = await fetchRetry(tasks, { method: 'POST', headers, body: JSON.stringify(body) }, signal)
    if (!sub.ok) throw new Error(`[imagegen] ${vendor.key}/${model} 视频提交失败 (HTTP ${sub.status}): ${await errorDetail(sub)}`)
    const job = await readJson(sub, `${vendor.key}/${model} 视频提交`)
    id = job?.id
    if (!id) throw new Error(`[imagegen] ${vendor.key}/${model} 视频提交无 task id: ${JSON.stringify(job).slice(0, 160)}`)
    // 先持久化远端 id，再进入任何可能失败/取消的轮询。
    await store.put({ id, provider: vendor.key, model, path, status: 'submitted', createdAt: Date.now() })
  }
  const deadline = Date.now() + Math.max(30_000, timeoutMs || 10 * 60 * 1000)
  const heartbeat = setInterval(() => { void store.put({ id, provider: vendor.key, model, path, status: 'processing' }).catch(() => {}) }, 60_000)
  let terminal = ''
  try {
    while (Date.now() < deadline) {
      await sleep(pollMs, signal)
      const g = await fetchRetry(`${tasks}/${encodeURIComponent(id)}`, { method: 'GET', headers }, signal)
      if (!g.ok) throw new Error(`视频轮询失败 (HTTP ${g.status}): ${await errorDetail(g)}`)
      const st = await readJson(g, `视频轮询 ${id}`)
      const status = String(st?.status || '').toLowerCase()
      if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'expired') {
        terminal = status === 'failed' ? 'failed' : status
        const why = st?.error?.message || st?.error || st?.message || ''
        throw new Error(`视频任务${terminal === 'failed' ? '失败' : terminal}${why ? `：${String(why).slice(0, 200)}` : ''}`)
      }
      if (status === 'succeeded' || status === 'completed' || status === 'success') {
        const url = st?.content?.video_url || st?.video_url || st?.content?.[0]?.url
        if (typeof url !== 'string' || !/^https?:/iu.test(url)) throw new Error(`视频任务完成但没有可下载的视频地址: ${JSON.stringify(st).slice(0, 200)}`)
        const r = typeof download === 'function' ? await download(url, signal) : await openDownload(url, false, signal)
        if (!r.ok) { cancelResponse(r); throw new Error(`视频下载失败 (HTTP ${r.status})`) }
        const bytes = await readResponseBytes(r, MAX_VIDEO, '视频')
        if (!isMp4(bytes)) throw new Error('视频结果不是有效的 MP4')
        await store.put({ id, provider: vendor.key, model, path, status: 'downloaded' })
        return { bytes, id }
      }
    }
    throw new Error('视频轮询超时')
  } catch (e) {
    await store.put({ id, provider: vendor.key, model, path, status: terminal || 'interrupted' }).catch(() => {})
    throw new Error(`[imagegen] ${vendor.key}/${model} 任务 ${id}：${String(e?.message ?? e)}；未重新提交，可用 task_id 恢复轮询`)
  } finally {
    clearInterval(heartbeat)
  }
}

async function generateVideoOne({ vendor, model, key, prompt, seconds, size, signal, store, path, taskId, timeoutMs, pollMs = 8000 }) {
  const root = videoRootOf(vendor)
  const headers = { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'dsh-go-imagegen/0.5' }
  if (key) headers.authorization = `Bearer ${key}`
  let id = String(taskId || '').trim()
  if (!id) {
    const body = { model, prompt }
    if (Number.isFinite(Number(seconds))) body.seconds = Number(seconds)
    if (size) body.size = size
    const sub = await fetchRetry(`${root}/videos`, { method: 'POST', headers, body: JSON.stringify(body) }, signal)
    if (!sub.ok) throw new Error(`[imagegen] ${vendor.key}/${model} 视频提交失败 (HTTP ${sub.status}): ${await errorDetail(sub)}`)
    const job = await readJson(sub, `${vendor.key}/${model} 视频提交`)
    id = job?.id
    if (!id) throw new Error(`[imagegen] ${vendor.key}/${model} 视频提交无 task id: ${JSON.stringify(job).slice(0, 160)}`)
    // 先持久化远端 id，再进入任何可能失败/取消的轮询。
    await store.put({ id, provider: vendor.key, model, path, status: 'submitted', createdAt: Date.now() })
  }
  const deadline = Date.now() + Math.max(30_000, timeoutMs || 10 * 60 * 1000)
  const heartbeat = setInterval(() => { void store.put({ id, provider: vendor.key, model, path, status: 'processing' }).catch(() => {}) }, 60_000)
  let terminal = ''
  try {
    while (Date.now() < deadline) {
      await sleep(pollMs, signal)
      const g = await fetchRetry(`${root}/videos/${encodeURIComponent(id)}`, { method: 'GET', headers }, signal)
      if (!g.ok) throw new Error(`视频轮询失败 (HTTP ${g.status}): ${await errorDetail(g)}`)
      const st = await readJson(g, `视频轮询 ${id}`)
      const status = String(st?.status || '').toLowerCase()
      if (status === 'failed' || status === 'error') {
        terminal = 'failed'
        throw new Error(`视频任务失败: ${JSON.stringify(st).slice(0, 200)}`)
      }
      if (status === 'completed' || status === 'succeeded' || status === 'success') {
        const url = st?.url || st?.video_url || st?.output?.[0]?.url
        let bytes
        if (typeof url === 'string' && /^https?:/iu.test(url)) {
          const r = await openDownload(url, false, signal)
          if (!r.ok) { cancelResponse(r); throw new Error(`视频下载失败 (HTTP ${r.status})`) }
          bytes = await readResponseBytes(r, MAX_VIDEO, '视频')
        } else {
          const c = await fetchRetry(`${root}/videos/${encodeURIComponent(id)}/content`, { method: 'GET', headers: { authorization: headers.authorization || '', 'user-agent': headers['user-agent'] } }, signal)
          if (!c.ok) throw new Error(`视频内容获取失败 (HTTP ${c.status}): ${await errorDetail(c)}`)
          bytes = await readResponseBytes(c, MAX_VIDEO, '视频')
        }
        if (!isMp4(bytes)) throw new Error('视频结果不是有效的 MP4')
        await store.put({ id, provider: vendor.key, model, path, status: 'downloaded' })
        return { bytes, id }
      }
    }
    throw new Error('视频轮询超时')
  } catch (e) {
    await store.put({ id, provider: vendor.key, model, path, status: terminal || 'interrupted' }).catch(() => {})
    throw new Error(`[imagegen] ${vendor.key}/${model} 任务 ${id}：${String(e?.message ?? e)}；未重新提交，可用 task_id 恢复轮询`)
  } finally {
    clearInterval(heartbeat)
  }
}

/**
 * 按模型目录的 videoGeneration 声明校验首尾帧与参考素材，规则照桥接
 * workbuddy_draw_video 的 validateVideoReferences（其源头是官方 CLI 的
 * 本地校验）：
 * - 每类参考素材的张数不超过 maxReferenceImages / maxReferenceVideos /
 *   maxReferenceAudios，合计不超过 maxReferenceMaterials；
 * - 混用两类以上参考素材要 allowMixedReferenceMaterials；
 * - 首帧要 supportsFirstFrame 不为 false，尾帧要 supportsFirstLastFrame
 *   不为 false，lastFrameRequiresFirstFrame 时尾帧必须配首帧；
 * - framesExclusiveWithReferenceMaterials 时首尾帧与参考素材不能同时给；
 * - referenceAudioRequiresVisualMaterial 时只给参考音频不行。
 *
 * 参考素材缺声明按 0（不支持）处理，与桥接一致：目录没声明支持的模型
 * 收到参考素材，有可能静默忽略后照常建任务、扣积分，所以本地先拒、
 * 一条请求都不发。帧本身只有目录显式声明 false / 要求配对时才拒。
 */
function validateWorkbuddyVideoInputs({ model, image, lastImage, referenceImages, referenceVideos, referenceAudios }, config) {
  const images = referenceImages?.length ?? 0
  const videos = referenceVideos?.length ?? 0
  const audios = referenceAudios?.length ?? 0
  const total = images + videos + audios
  const fail = (message) => { throw new Error(`[imagegen] workbuddy/${model} ${message}，未提交`) }
  const checkCount = (label, count, max) => {
    if (count === 0) return
    const limit = max ?? 0
    if (limit <= 0) fail(`在目录里没有声明支持参考${label}（收到 ${count} 个）`)
    if (count > limit) fail(`最多收 ${limit} 个参考${label}，收到 ${count} 个；不会静默丢掉多出的那几个`)
  }
  checkCount('图', images, config?.maxReferenceImages)
  checkCount('视频', videos, config?.maxReferenceVideos)
  checkCount('音频', audios, config?.maxReferenceAudios)
  if (config?.maxReferenceMaterials !== undefined && total > config.maxReferenceMaterials) fail(`参考素材合计最多 ${config.maxReferenceMaterials} 个，收到 ${total} 个`)
  if ([images, videos, audios].filter((n) => n > 0).length > 1 && config?.allowMixedReferenceMaterials !== true) fail('不允许混用参考图、参考视频、参考音频')
  const hasFirst = image !== undefined
  const hasLast = lastImage !== undefined
  if (hasFirst && config?.supportsFirstFrame === false) fail('不支持首帧')
  if (hasLast && config?.supportsFirstLastFrame === false) fail('不支持尾帧')
  if (hasLast && !hasFirst && config?.lastFrameRequiresFirstFrame === true) fail('给尾帧时必须同时给首帧（image）')
  if ((hasFirst || hasLast) && total > 0 && config?.framesExclusiveWithReferenceMaterials === true) fail('首尾帧与参考素材不能同时给：要锁住画面用 image / last_image，要锁住主体外观用 reference_images')
  if (audios > 0 && config?.referenceAudioRequiresVisualMaterial === true && !hasFirst && !hasLast && images === 0 && videos === 0) fail('给参考音频时还需要至少一个视觉素材（首帧、参考图或参考视频）')
}

/**
 * WorkBuddy 视频直连：与桥接插件 workbuddy_draw_video 同一套官方网关与凭据
 * （vault token），不再让模型绕去调用桥接工具。
 *   提交 POST {base}/v2/videos/generations → data.id（任务 id，先落账本再轮询）
 *   轮询 POST {base}/v2/videos/tasks {task_id}，data.status 为
 *   pending/processing/completed/failed；completed 时 data.data[].url 是视频地址，
 *   data.usage.credit 是本轮实际扣费（带回给调用方播报，没返回就不报）。
 * 请求体与桥接 buildVideoBody 同形：首尾帧模式带 image_url / last_image_url，
 * 参考模式带 reference_images[{image_url}] / reference_videos[{video_url}] /
 * reference_audios[{audio_url}]；extra_parameters 放 resolution / enable_audio /
 * aspect_ratio（有帧时不传 aspect_ratio，画幅由输入图决定，与桥接口径一致）。
 * 提交前先按 modelConfig（目录的 videoGeneration 声明）校验帧与参考素材。
 * download 仅供离线测试注入；生产恒为 openDownload（带内网拦截与 DNS 固定）。
 */
async function generateWorkbuddyVideoOne({ vendor, model, prompt, seconds, aspect, resolution, image, lastImage, referenceImages, referenceVideos, referenceAudios, modelConfig, signal, store, path, taskId, timeoutMs = 600_000, pollMs = 5_000, download = openDownload }) {
  const cred = vmgr.workbuddyCredential()
  if (!cred) throw new Error('[imagegen] WorkBuddy 未登录：vault 里没有可用 token')
  const base = cred.region === 'global' ? 'https://www.workbuddy.ai' : 'https://copilot.tencent.com'
  const headers = {
    'content-type': 'application/json', accept: 'application/json',
    authorization: `Bearer ${cred.token}`, 'user-agent': 'WorkBuddy/5.36.1', 'x-product': 'WorkBuddy',
  }
  if (cred.uid) headers['x-user-id'] = cred.uid
  if (cred.domain) headers['x-domain'] = cred.domain
  let id = taskId
  if (!id) {
    validateWorkbuddyVideoInputs({ model, image, lastImage, referenceImages, referenceVideos, referenceAudios }, modelConfig)
    const extra = { enable_audio: true }
    if (resolution) extra.resolution = resolution
    if (!image && !lastImage && aspect) extra.aspect_ratio = aspect
    const body = { prompt, model, seconds, negative_prompt: '', watermark: true, extra_parameters: extra }
    if (image) body.image_url = image
    if (lastImage) body.last_image_url = lastImage
    if (referenceImages?.length) body.reference_images = referenceImages.map((url) => ({ image_url: url }))
    if (referenceVideos?.length) body.reference_videos = referenceVideos.map((url) => ({ video_url: url }))
    if (referenceAudios?.length) body.reference_audios = referenceAudios.map((url) => ({ audio_url: url }))
    const sub = await fetchRetry(`${base}/v2/videos/generations`, { method: 'POST', headers, body: JSON.stringify(body) }, signal)
    if (!sub.ok) throw new Error(`[imagegen] workbuddy 视频提交失败 (HTTP ${sub.status}): ${await errorDetail(sub)}`)
    const j = await readJson(sub, 'workbuddy 视频提交')
    if (j?.code !== undefined && j.code !== 0) throw new Error(`[imagegen] workbuddy 视频提交失败: ${j?.msg || JSON.stringify(j).slice(0, 160)}`)
    id = j?.data?.id
    if (!id) throw new Error(`[imagegen] workbuddy 视频提交无 task id: ${JSON.stringify(j).slice(0, 160)}`)
    await store.put({ id, provider: vendor.key, model, path, status: 'submitted', createdAt: new Date().toISOString() })
  }
  const deadline = Date.now() + timeoutMs
  let pollFails = 0
  try {
    for (;;) {
      if (Date.now() > deadline) throw new Error('轮询超时')
      let j
      try {
        const r = await fetchRetry(`${base}/v2/videos/tasks`, { method: 'POST', headers, body: JSON.stringify({ task_id: id }) }, signal)
        if (!r.ok) throw new Error(`轮询 HTTP ${r.status}: ${await errorDetail(r)}`)
        j = await readJson(r, `workbuddy 视频轮询 ${id}`)
        if (j?.code !== undefined && j.code !== 0) throw new Error(`轮询上游错误: ${j?.msg || ''}`)
        pollFails = 0
      } catch (e) {
        // 轮询是只读查询：瞬时失败容忍 3 次再放弃，任务本身不重提。
        if (signal?.aborted) throw e
        pollFails += 1
        if (pollFails > 3) throw new Error(`workbuddy 视频 ${id} ${String(e?.message ?? e)}`)
        await sleep(pollMs, signal)
        continue
      }
      const d = j?.data ?? {}
      const status = String(d.status || '').toLowerCase()
      if (status === 'completed') {
        const url = (Array.isArray(d.data) ? d.data : []).map((x) => x?.url).find((u) => typeof u === 'string' && u)
        if (!url) throw new Error(`[imagegen] workbuddy 视频 ${id} 成功但无视频 URL`)
        const dl = await download(url, false, signal)
        if (!dl.ok) { cancelResponse(dl); throw new Error(`[imagegen] workbuddy 视频下载失败 (HTTP ${dl.status})`) }
        const bytes = await readResponseBytes(dl, MAX_VIDEO, 'workbuddy 视频')
        if (!isMp4(bytes)) throw new Error(`[imagegen] workbuddy 视频 ${id} 返回的不是 MP4`)
        await store.put({ id, provider: vendor.key, model, path, status: 'downloaded', createdAt: new Date().toISOString() })
        const credit = Number(d?.usage?.credit)
        return { bytes, id, ...(Number.isFinite(credit) ? { credit } : {}) }
      }
      if (status === 'failed') throw new Error(`[imagegen] workbuddy 视频任务失败: ${JSON.stringify(d).slice(0, 200)}`)
      await sleep(pollMs, signal)
    }
  } catch (e) {
    try { await store.put({ id, provider: vendor.key, model, path, status: 'interrupted', createdAt: new Date().toISOString() }) } catch {}
    throw new Error(`[imagegen] workbuddy 视频任务 ${id} 未重新提交，可用 task_id 恢复轮询；${String(e?.message ?? e)}`)
  }
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
const INLINE_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }

/** 查询类工具的通用文本输出（宿主 defineTool 要求 output.schema + output.render 均存在）。 */
const TEXT_OUTPUT = {
  schema: { type: 'object', additionalProperties: true, properties: {} },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
}

const IMAGE_ITEM = {
  type: 'object', additionalProperties: false, properties: {
    path: { type: 'string', required: true }, attached: { type: 'boolean', required: true },
    image: { type: 'object', additionalProperties: false, properties: {
      attachmentId: { type: 'string', required: true }, mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'], required: true },
      bytes: { type: 'integer', required: true }, width: { type: 'integer', required: true }, height: { type: 'integer', required: true }, name: { type: 'string' },
    } },
    note: { type: 'string' },
  },
}
const OUTPUT_SCHEMA = {
  type: 'object', additionalProperties: false, properties: {
    provider: { type: 'string', required: true }, model: { type: 'string', required: true },
    aspect: { type: 'string', required: true }, size: { type: 'string', required: true }, prompt: { type: 'string', required: true },
    images: { type: 'array', required: true, items: IMAGE_ITEM },
    failures: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      index: { type: 'integer', required: true }, message: { type: 'string', required: true } } } },
    tried: { type: 'array', items: { type: 'string' } },
    selectionNotes: { type: 'array', items: { type: 'string' } },
    // execute() 返回 mode（inline / link / file），render 依此决定是否追加会话内链接。
    // schema 必须声明，否则 additionalProperties: false 会将成功结果判为非法输出。
    mode: { type: 'string', enum: ['inline', 'link', 'file'] },
    // 本轮积分消耗：仅当上游响应带 usage（如 WorkBuddy 的 usage.credit）时
    // 才出现；total 为本轮（含 count 多张）合计，source 为供应商 key。
    // 上游没返回用量时整个字段缺席，不估算、不编造。
    credit: { type: 'object', additionalProperties: false, properties: {
      total: { type: 'number', required: true }, source: { type: 'string', required: true } } },
  },
}

const STANDARD = [
  '【调用标准 · 单次单通道，失败由用户决定下一步】',
  '1) prompt 写清主体、艺术风格、构图、光线、主色调/材质。直接调用，不先做计费试探。',
  '2) 先看模型就调 imagegen_models；返回的 provider 与 model 最好成对传入，避免同名模型落到不同网关。',
  '3) provider 省略或 auto = 只自动选择一次当前最高优先级且有凭据的通道。提交后不重试、不改 prompt、不换模型/供应商（唯一的尺寸降档例外见第 9 条）。失败会列出可选替代，必须先告诉用户并等其确认。',
  '4) 显式 provider/model 会原样使用；provider:auto + model 也只会选择确实声明该模型的供应商，不会静默换成默认模型。model 也可传配置里定义的别名（设置页 models 的 "<通道>/<别名>" 键），会先解析成真实模型 id；别名与真实 id 同名时以真实 id 为准。',
  '5) aspect 省略用设置画幅；count 1–4 表示用户明确要 N 张，每张只提交一次；某张失败后停止后续张数，保留已生成结果并报告。',
  '6) image 支持 http(s) URL、合法 PNG/JPEG/WebP data URI，以及工作区/手机存储/宿主附件目录中的真实图片；不读取其它本地文件。多张参考图用 images 传（多图改图目前仅 WorkBuddy 通道收全部参考图，其它通道传多张会明确拒绝，不会静默丢图）。',
  '7) 结果含内联附件与 Markdown 图片链接，逐条原样贴进回复。水印完全由上游决定，本工具不裁切或修改图片。',
  '8) Pollinations 虽免费，也按生成操作只请求一次；限流时报告稍后再试，不在后台重复请求。',
  '9) 尺寸降档例外：WorkBuddy / Trae 若被上游以「尺寸不支持」拒绝（被拒的那次未出图、未计费），会换一个更小的合法尺寸自动重提一次；除此之外不存在任何自动重试。',
  '10) 自动选择时免费通道固定排在链尾：先选付费/宿主池通道，免费源只作最后兜底。',
  '11) provider 传 "qwen" 是别名：会在 qwen-mm / qwen-wanx / qwen-oai 中按优先顺序选第一家可用的，而不是某一家固定供应商。',
  '12) 结果带 credit 字段时（目前仅 WorkBuddy 在响应里返回用量），把本轮积分消耗如实告诉用户；没有该字段就是上游没报，不要估算。',
].join('\n')

    /** 视频模型清单：v.videos 是宿主元数据分类后的权威结果，通用名称也要保留。 */
function videoModelsOf(v) {
  return [...new Set([
    ...(v.videos || []).map((x) => (typeof x === 'string' ? x : x?.id)),
    ...(v.models || []).filter((x) => typeof x === 'string' && VIDEO_NAME_RE.test(x)),
  ].filter((x) => typeof x === 'string' && x.length > 0))]
}

/**
 * 只选定一个视频供应商，绝不换源。
 * 顺序：恢复任务的账本记录 → 显式 provider → 配置的 defaultProvider → 能出视频的第一家。
 * 返回 want 用于错误文案，让用户看到究竟在找谁。
 */
function selectVideoVendor(vendors, { previous, provider, model, configured } = {}) {
  const videoModels = (v) => videoModelsOf(v)
  const explicitProvider = typeof provider === 'string' && provider.trim() ? provider.trim() : ''
  const configuredProvider = typeof configured === 'string' && configured.trim() && configured !== 'auto' ? configured.trim() : ''
  const want = previous?.provider || explicitProvider || configuredProvider
  let vendor = previous ? vendors.find((v) => v.key === previous.provider) : undefined
  // 按名字命中也要确认这家真的声明了视频模型，否则会把文生图网关当成视频源。
  if (!vendor && !previous && want) {
    const hit = vendors.find((v) => v.key === want)
    if (hit && videoModels(hit).length > 0) vendor = hit
  }
  if (!vendor && !previous && !want) {
    const requestedModel = typeof model === 'string' ? model.trim() : ''
    vendor = vendors.find((v) => (requestedModel ? videoModels(v).includes(requestedModel) : videoModels(v).length > 0))
  }
  return { vendor, want, videoModels }
}


export function apply(ctx, config) {
  const cfg = () => ({
    defaultProvider: unbox(config?.defaultProvider, 'auto'),
    apiKeys: unbox(config?.apiKeys, {}), baseUrls: unbox(config?.baseUrls, {}),
    models: unbox(config?.models, {}), customProviders: unbox(config?.customProviders, {}),
    maxEdge: unbox(config?.maxEdge, {}), maxPixels: unbox(config?.maxPixels, {}),
    outDir: unbox(config?.outDir, ''), imageDir: unbox(config?.imageDir, ''),
    videoDir: unbox(config?.videoDir, ''), audioDir: unbox(config?.audioDir, ''),
    attachToConversation: unbox(config?.attachToConversation, true),
    inlineAttach: unbox(config?.inlineAttach, true),
    count: unbox(config?.count, 1), aspect: unbox(config?.aspect, '2:3'),
    requestTimeoutMs: unbox(config?.requestTimeoutMs, 300_000),
    priority: unbox(config?.priority, []), disabledVendors: unbox(config?.disabledVendors, []),
    pollinationsEnabled: unbox(config?.pollinationsEnabled, true),
    autoDiscover: unbox(config?.autoDiscover, true), qualityPrompt: unbox(config?.qualityPrompt, true),
    quality: unbox(config?.quality, 'ultra'),
  })
  // outDir 是基目录：三类产出各自进固定子目录；imageDir/videoDir/audioDir 可单项覆盖。
  const KIND_SUBDIR = { image: 'generate_image', video: 'generate_video', audio: 'generate_audio' }
  const defaultBase = () => existsSync('/sdcard/Download') ? '/sdcard/Download/DSH-Go' : homedir()
  const baseOf = (c) => (c.outDir === '' ? defaultBase() : c.outDir)
  const outDirOf = (c) => baseOf(c)
  const dirOf = (c, kind) => {
    const explicit = kind === 'image' ? c.imageDir : kind === 'video' ? c.videoDir : c.audioDir
    if (typeof explicit === 'string' && explicit !== '') return explicit
    return join(baseOf(c), KIND_SUBDIR[kind])
  }

  // 启动时从磁盘载入有序供应商列表（设置页保存的优先顺序）。
  void vmgr.loadVendors().then(refreshVendorCache).catch(() => {})

  // /imagegen/<file> 静态路由（内联兜底链接）
  let inlineBaseUrl
  ctx.inject(['webServer'], (webCtx) => {
    const web = webCtx.get('webServer')
    if (web === undefined) return
    const sendJson = (res, status, obj) => {
      const body = Buffer.from(JSON.stringify(obj))
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(body.byteLength), 'cache-control': 'no-store' })
      res.end(body)
    }
    const readBody = (req) => new Promise((resolvePromise, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > 512 * 1024) { reject(new Error('body too large')); return }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (size > 512 * 1024) return
        try { const text = Buffer.concat(chunks).toString('utf8'); resolvePromise(text ? JSON.parse(text) : {}) } catch (e) { reject(e) }
      })
      req.on('error', reject)
    })

    webCtx.effect(() => {
      inlineBaseUrl = process.env.DSH_WEB_URL?.replace(/\/+$/u, '') ?? `http://127.0.0.1:${web.port}`
      const dispose = web.register({ kind: 'prefix', path: '/imagegen', handler: (req, res) => {
        try {
          if (!isLoopbackRequest(req)) { sendJson(res, 403, { ok: false, error: 'loopback only' }); return }
          if (req.method === 'POST') {
            const type = String(req.headers?.['content-type'] || '').split(';', 1)[0].trim().toLowerCase()
            if (type !== 'application/json' || req.headers?.['x-imagegen-request'] !== '1') {
              sendJson(res, 415, { ok: false, error: 'JSON mutation with x-imagegen-request required' }); return
            }
          }
          const pn = new URL(req.url ?? '/', 'http://x').pathname

          // 供应商管理 API
          if (pn === '/imagegen/vendors' && req.method === 'GET') {
            void (async () => {
              const rawList = await vmgr.loadVendors()
              // 明文 apiKey 不返回前端，仅提供是否存在；revision 防止旧快照覆盖并发修改。
              const list = rawList.map((v) => {
                if (!v || typeof v !== 'object') return v
                const { apiKey, ...rest } = v
                return { ...rest, hasApiKey: typeof apiKey === 'string' && apiKey !== '' }
              })
              sendJson(res, 200, { ok: true, presets: vmgr.PRESETS, vendors: list, file: vmgr.VENDOR_FILE, revision: vendorRevision(rawList) })
            })()
            return
          }
          if (pn === '/imagegen/vendors' && req.method === 'POST') {
            void readBody(req).then(async (body) => {
              const list = Array.isArray(body.vendors) ? body.vendors : null
              if (!list) throw new Error('vendors 必须是数组')
              const final = await vmgr.mutateVendors(async (prev) => {
                const current = await vmgr.loadVendors()
                if (!body.revision || vendorRevision(current) !== body.revision) {
                  const error = new Error('供应商配置已变化，请刷新后重试；本次没有覆盖新修改')
                  error.statusCode = 409
                  throw error
                }
                // GET 已移除 apiKey；未带 key 的行在原子读改写队列里沿用磁盘原值。
                const prevKey = new Map(prev.map((p) => [p?.key, p?.apiKey]))
                const normed = []
                for (const v of list) {
                  const row = { ...v }
                  delete row.hasApiKey
                  if (!row.apiKey && prevKey.get(row.key)) row.apiKey = prevKey.get(row.key)
                  const n = vmgr.normalizeVendor(row)
                  if (!n.ok) throw new Error(`${v?.key || '?'}: ${n.error}`)
                  normed.push(n.vendor)
                }
                const next = normed.length ? normed : vmgr.defaultVendors()
                next.sort((a, b) => a.order - b.order)
                return next
              })
              refreshVendorCache(final)
              const masked = final.map(({ apiKey, ...rest } = {}) => ({ ...rest, hasApiKey: typeof apiKey === 'string' && apiKey !== '' }))
              sendJson(res, 200, { ok: true, vendors: masked, count: final.length, live: true, revision: vendorRevision(final) })
            }).catch((e) => sendJson(res, e.statusCode || 400, { ok: false, error: e.message }))
            return
          }
          if (pn === '/imagegen/test' && req.method === 'POST') {
            void readBody(req).then(async (body) => {
              const r = await vmgr.testVendor(body.vendor || {}, { deep: body.deep === true })
              sendJson(res, 200, r)
            }).catch((e) => sendJson(res, 400, { ok: false, steps: [{ label: '请求', status: 'fail', detail: e.message }] }))
            return
          }

          // 静态图片（内联兜底链接）
          if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
          if (!pn.startsWith('/imagegen/')) { res.writeHead(404); res.end('not found'); return }
          const fn = decodeURIComponent(pn.slice('/imagegen/'.length))
          if (!/^[\w.-]+\.(?:jpg|jpeg|png|webp)$/iu.test(fn)) { res.writeHead(404); res.end('not found'); return }
          const file = join(dirOf(cfg(), 'image'), fn)
          void readFile(file).then((data) => {
            res.writeHead(200, { 'content-type': INLINE_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': String(data.byteLength), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
            if (req.method === 'HEAD') res.end(); else res.end(data)
          }, () => { res.writeHead(404); res.end('not found') })
        } catch (e) { sendJson(res, 400, { ok: false, error: String(e?.message ?? e) }) }
      } })
      return () => { dispose(); inlineBaseUrl = undefined }
    }, 'imagegen: inline image route')
  })

  ctx.inject(['attachments'], (imageCtx) => {
    const register = (def) => imageCtx.tools.register(defineTool(def))

    // 工具 1：主生图
    register({
      name: 'generate_image',
      description: `生成图片并内联显示在对话里。${STANDARD}`,
      parameters: {
        prompt: { type: 'string', required: true, description: '完整画面描述：主体、风格、构图、光线、配色/材质。必须明确风格与配色，避免平淡纸片感。图生图时描述期望的修改。' },
        provider: { type: 'string', description: '省略或 "auto" = 只自动选择一次当前最高优先级通道；也可锁定通道名。提交失败后不会自动切换。' },
        model: { type: 'string', description: '可选：从 imagegen_models 的 models 里挑一个 id 锁定本次调用。' },
        aspect: { type: 'string', enum: ['1:1', '2:3', '3:4', '9:16', '16:9'], description: '长宽比。省略 = 用设置里的画幅（不要为了「默认竖版」显式传 2:3，那会覆盖设置）。' },
        count: { type: 'integer', description: '生成几张（1–4），默认 1。' },
        image: { type: 'string', description: '参考图（可选）：http(s) URL / 绝对路径 / data URI。改图只给一张时用它。' },
        images: { type: 'array', items: { type: 'string' }, description: '多张参考图（可选）：每项同 image。多图改图目前仅 WorkBuddy 通道（走 /v2/images/edits 的 image 数组，全部参考图都发）；其它通道传多张会明确报错。与 image 同时传时 image 排第一、合并使用。' },
        size: { type: 'string', description: '可选：直接指定像素尺寸，如 "2048x3072"。有已知上限的通道会等比裁到合法值（上限取供应商上限与 quality 档位中的较小者）；没有上限信息的通道原样发送。省略则按 quality 档位与画幅计算尺寸。' },
        quality: { type: 'string', enum: ['standard', 'high', 'ultra', 'max'], description: '清晰度档位：standard≈1MP / high≈2.3MP / ultra≈4.2MP（默认）/ max≈8.4MP。实际尺寸 = min(档位上限, 供应商上限)，按画幅吃满；对不认任意尺寸的通道（部分 OpenAI 兼容接口）仍用固定档。' },
        text_lines: { type: 'array', items: { type: 'string' }, description: '需逐字出现在图内的文字行。' },
        seed: { type: 'integer', description: '随机种子（尽力而为）。' },
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => {
          const blocks = []
          const items = Array.isArray(value.images) ? value.images : []
          if (Array.isArray(value.selectionNotes) && value.selectionNotes.length) {
            blocks.push({ type: 'text', text: `自动选择说明：${value.selectionNotes.join('；')}` })
          }
          for (const item of items) {
            const meta = item.image
            let env = `<path>${item.path}</path>\n<type>image</type>\n<content>\n`
            env += `${value.provider} · ${value.model} · ${value.aspect} (${value.size})\n`
            env += meta !== undefined ? `${meta.mediaType} image, ${meta.width}x${meta.height} px, ${meta.bytes} bytes` : (item.note ?? 'saved (not attached)')
            env += '</content>'
            blocks.push({ type: 'text', text: env })
            if (meta !== undefined) blocks.push({ type: 'image', attachment: {
              attachmentId: meta.attachmentId, mediaType: meta.mediaType, bytes: meta.bytes, width: meta.width, height: meta.height,
              ...(meta.name === undefined ? {} : { name: meta.name }),
            } })
          }
          for (const f of (Array.isArray(value.failures) ? value.failures : [])) blocks.push({ type: 'text', text: `⚠ #${f.index} ${f.message}` })
          if (value.credit && Number.isFinite(value.credit.total)) {
            const src = value.credit.source === 'workbuddy' ? 'WorkBuddy' : value.credit.source
            blocks.push({ type: 'text', text: `本轮消耗 ${value.credit.total} 积分（${src}）` })
          }
          if (inlineBaseUrl !== undefined && items.length && value.mode !== 'file') {
            const links = items.map((i) => `![${basename(i.path)}](${inlineBaseUrl}/imagegen/${encodeURIComponent(basename(i.path))})`)
            blocks.push({ type: 'text', text: '\n会话内链接（请逐条原样内嵌进回复）：\n' + links.join('\n') })
          }
          return blocks
        },
        presentationMeta: (_a, v) => ({ provider: v.provider, model: v.model, paths: v.images.map((i) => i.path), failures: (v.failures || []).map((f) => ({ index: f.index, message: f.message })) }),
      },
      async execute(args, exec) {
        const c = cfg()
        const outDir = dirOf(c, 'image')
        const promptRaw = typeof args.prompt === 'string' ? args.prompt.trim() : ''
        if (!promptRaw) throw new Error('generate_image: prompt 不能为空')
        const aspect = typeof args.aspect === 'string' && args.aspect.trim() ? args.aspect.trim() : c.aspect
        const count = Math.min(Math.max(Number.isInteger(args.count) ? args.count : c.count, 1), 4)
        const provider = typeof args.provider === 'string' && args.provider.trim() ? args.provider.trim() : c.defaultProvider
        const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined
        const sizeArg = typeof args.size === 'string' && args.size.trim() ? args.size.trim() : ''
        const qualityArg = typeof args.quality === 'string' && args.quality.trim() ? args.quality.trim() : c.quality
        const prompt = buildPrompt(promptRaw, args.text_lines, c.qualityPrompt)
        const signal = AbortSignal.any([exec.signal ?? new AbortController().signal, AbortSignal.timeout(c.requestTimeoutMs)])
        await mkdir(outDir, { recursive: true })

        const built = await buildChain(c, provider, model, signal)
        if (built.length === 0) {
          const why = Array.isArray(built.skipped) && built.skipped.length
            ? `；跳过明细：${built.skipped.join('、')}`
            : ''
          throw new Error(`generate_image: 没有可用供应商。请检查 ~/.dsh/.credentials.yaml 的 refs 段是否配置了对应 key，或开启 pollinationsEnabled 免费兜底${why}`)
        }
        // 图生图：先把参考图转为供应商可接受的形态（URL / data URI），
        // 再只保留支持 image 入参的候选，避免向纯文生图通道发送无用请求。
        // image 是单图老参数、images 是多图新参数；同时给时 image 排第一合并。
        const rawRefs = []
        if (typeof args.image === 'string' && args.image.trim() !== '') rawRefs.push(args.image)
        if (args.images !== undefined && args.images !== null) {
          if (!Array.isArray(args.images)) throw new Error('generate_image: images 必须是字符串数组（多张参考图），只给一张请改用 image')
          for (const item of args.images) {
            if (typeof item !== 'string' || item.trim() === '') throw new Error('generate_image: images 的每一项都必须是非空字符串（参考图路径 / URL / data URI）')
            rawRefs.push(item)
          }
        }
        const refImages = []
        for (const ref of rawRefs) refImages.push(await refToImageArg(ref))
        const refImage = refImages[0]
        if (refImage !== undefined && !enh.supportsImage(built[0].vendor, built[0].model)) {
          const runtimeByKey = new Map(buildVendors(c).map((v) => [v.key, v]))
          const alternatives = (built.alternatives || [])
            .filter((x) => runtimeByKey.has(x.provider) && enh.supportsImage(runtimeByKey.get(x.provider), x.model))
          throw new Error(`generate_image: ${built[0].vendor.key}/${built[0].model} 不支持图生图，未切换通道。可选：${alternatives.map((x) => `${x.provider}/${x.model}`).join('、') || '请在面板选择支持图生图的模型'}`)
        }
        // 多图改图目前只有 WorkBuddy 的 edits 端点收 image 数组；其它通道的
        // 实现只发单张 image，多图时明确拒绝，不静默丢图、不偷偷只用第一张。
        if (refImages.length > 1 && built[0].vendor.kind !== 'workbuddy') {
          throw new Error(`generate_image: ${built[0].vendor.key}/${built[0].model} 不支持多图改图（收到 ${refImages.length} 张参考图），未提交。多图改图请用 provider=workbuddy，或只传一张参考图`)
        }
        const cand = built[0]
        const tag = `${cand.vendor.key}/${cand.model}`
        const tried = [`${tag}（单次提交）`]
        const failures = [], committed = []
        // 积分汇总：generateOne 在上游响应带 usage 时把 credit 挂在返回数组上；
        // 多张（count>1）逐张累加。上游没报就保持 creditSeen=false，输出里不出现。
        let creditTotal = 0, creditSeen = false
        const usedSize = resolveSize(aspect, sizeArg, cand.vendor, cand.model, qualityArg)
        const seed = Number.isInteger(args.seed) ? args.seed : undefined
        const attempt = async () => {
          const imgs = await generateOne(cand, { prompt, aspect, signal, timeoutMs: c.requestTimeoutMs, image: refImage, images: refImages.length > 1 ? refImages : undefined, seed, size: sizeArg, quality: qualityArg })
          if (!imgs.length) throw new Error('通道未返回图片')
          if (Number.isFinite(imgs.credit)) { creditTotal += imgs.credit; creditSeen = true }
          for (const img of imgs) {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
            const name = `${stamp}-${committed.length + 1}-${randomUUID().slice(0, 4)}${imageExtension(img.mediaType)}`
            const path = join(outDir, name)
            await writeFileAtomic(path, img.data)
            let item = { path, attached: false, note: c.attachToConversation ? '仅链接（未内嵌附件）' : '仅落盘' }
            if (c.attachToConversation && c.inlineAttach) {
              const att = imageCtx.get('attachments')
              if (att) {
                try { const ref = await att.saveImage({ data: img.data, mediaType: img.mediaType, name }); item = { path, attached: true, image: {
                  attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height,
                  ...(ref.name === undefined ? {} : { name: ref.name }),
                } } } catch (e) { item = { path, attached: false, note: `附件失败：${String(e.message).slice(0, 120)}` } }
              }
            }
            committed.push(item)
          }
        }

        for (let n = 0; n < count; n++) {
          try { await attempt() }
          catch (e) {
            const msg = String(e?.message ?? e)
            const alternatives = (built.alternatives || []).map((x) => `${x.provider}/${x.model}`).join('、') || '暂无'
            failures.push({ index: n + 1, message: `${tag}: ${msg.slice(0, 300)}；未重试、未换模型/供应商。候选：${alternatives}` })
            if (n + 1 < count) failures.push({ index: n + 2, message: '为避免继续产生费用，剩余张数已停止' })
            break
          }
        }
        if (committed.length === 0) throw new Error(`generate_image: ${tag} 本次失败；没有自动重试或切换。${failures.map((f) => `#${f.index} ${f.message}`).join('；')}${built.autoSelected && built.skipped?.length ? `；自动选择时跳过：${built.skipped.join('、')}` : ''}。请把候选告知用户，确认后再调用`)
        const mode = !c.attachToConversation ? 'file' : (c.inlineAttach === false ? 'link' : 'inline')
        return { provider: cand.vendor.key, model: cand.model, aspect, size: usedSize, prompt, images: committed, failures, tried, selectionNotes: built.autoSelected ? (built.skipped || []) : [], mode, ...(creditSeen ? { credit: { total: creditTotal, source: cand.vendor.key } } : {}) }
      },
    })

    // 工具 2：可用模型列表与健康检查
    register({
      name: 'imagegen_models',
      description: '列出宿主与插件供应商的图片模型，区分“已验证”和“待验证”。返回 provider/model 对应关系；generate_image 只自动选择一次，不做失败切换。默认读缓存立即返回并后台异步刷新；refresh=true 才同步等待重新探测。',
      parameters: { refresh: { type: 'boolean', description: 'true 强制刷新发现缓存并同步等待探测结果；默认读缓存立即返回、后台异步刷新。' } },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        if (args?.refresh) { discoverCache = { map: new Map() } }
        const c = cfg()
        const signal = withTimeoutSignal(exec?.signal, PROBE_TOTAL_BUDGET_MS)
        const { vendors, meta } = await readProbe(c, { refresh: args?.refresh === true, signal })
        const usable = vendors.filter((v) => v.available)
        const verified = usable.filter((v) => v.verified)
        const allModels = [...new Set(usable.flatMap((v) => v.models))]
        const modelProviders = {}
        for (const v of usable) for (const model of v.models) {
          if (!modelProviders[model]) modelProviders[model] = []
          modelProviders[model].push(v.key)
        }
        return {
          ok: usable.length > 0,
          recommended: (verified[0] || usable[0])?.model ?? null,
          models: allModels,
          modelProviders,
          priority: vendors.map((v) => v.key),
          vendors,
          ...meta,
          usage: STANDARD,
          hint: '优先把 provider 与 model 成对传入；verified=true 才表示本次只读探测已验证，其余为待验证候选。失败后不会自动切换。cached=true 表示本次读的是缓存（cacheAt 为探测时间），后台刷新完成后下次查询可拿到新结果。',
        }
      },
    })

    // 工具 3：状态速查
    register({
      name: 'imagegen_status',
      description: '一行式状态：哪些供应商有 key / 可用、免费兜底是否开、当前优先级、以及失败时的应对思路。排查「生图为什么没出来」时先调它。默认读缓存立即返回并后台异步刷新；refresh=true 才同步等待重新探测。',
      parameters: { refresh: { type: 'boolean', description: 'true 强制同步重新探测全部供应商；默认读缓存立即返回、后台异步刷新。' } },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const c = cfg()
        const signal = withTimeoutSignal(exec?.signal, PROBE_TOTAL_BUDGET_MS)
        const { vendors, meta } = await readProbe(c, { refresh: args?.refresh === true, signal })
        // 配置自检：默认模型是否仍在该家实时清单里。不在 = 调用必然 404，先在这里暴露。
        const audit = []
        for (const v of vendors) {
          if (!v.available) continue
          const list = Array.isArray(v.models) ? v.models : []
          if (v.model && list.length && !list.includes(v.model)) {
            audit.push({ vendor: v.key, defaultModel: v.model, liveModels: list.slice(0, 6) })
          }
        }
        return {
          configAudit: audit.length ? audit : '一致（默认模型都在实时清单里）',
          defaultProvider: c.defaultProvider, aspect: c.aspect, outDir: outDirOf(c),
          dirs: { image: dirOf(c, 'image'), video: dirOf(c, 'video'), audio: dirOf(c, 'audio') },
          attachToConversation: c.attachToConversation, autoDiscover: c.autoDiscover,
          priority: vendors.map((v) => `${v.key}:${v.available ? (v.verified ? '已验证' : '待验证') : '不可用'}(${v.reason})`),
          freeFallback: vendors.some((v) => v.free && v.available),
          ...meta,
          troubleshooting: '失败信息会保留实际 provider/model 与候选；先把候选告知用户，得到确认后再手动换源。插件不会自动重试提交、改写 prompt 或切换通道。',
          usage: STANDARD,
        }
      },
    })

    // 工具 4：供应商测试，与设置页「测试」按钮共用同一实现
    register({
      name: 'imagegen_vendor_test',
      description: '测试一条生图供应商配置是否可用：真验域名解析、/models 鉴权（能抓出填错的 url / 无效的体验凭证 key）、端点连通，可选真出一张小图。填完 baseUrl / apiKey 后先调它再保存，避免「填错了 url 都不知道」。也可不传 vendor 直接测试当前已保存列表里的全部条目。',
      parameters: {
        vendor: { type: 'object', additionalProperties: true, properties: {}, description: '单条供应商配置（key/baseUrl/endpoint/modelsUrl/model/kind/apiKey/free 等）；省略则测当前列表全部。' },
        deep: { type: 'boolean', description: 'true 额外真出一张 64px 小图（会占一次额度/免费限流窗口）。' },
      },
      output: TEXT_OUTPUT,
      async execute(args) {
        const deep = args?.deep === true
        if (args?.vendor && typeof args.vendor === 'object') {
          return { mode: 'single', deep, result: await vmgr.testVendor(args.vendor, { deep }) }
        }
        const list = await vmgr.loadVendors()
        const results = []
        for (const v of list) results.push({ key: v.key, ...(await vmgr.testVendor(v, { deep: false })) })
        return { mode: 'all', count: results.length, presets: vmgr.PRESETS.map((p) => p.key), results, hint: '单条深测用 imagegen_vendor_test({vendor:{...},deep:true})；设置页也能逐条测试。' }
      },
    })


// 工具 5：通用视频生成（OpenAI 风格 /v1/videos，如 nachoneko 的 MiniMax-H3；
// WorkBuddy 走它自己的官方网关直连，见 generateWorkbuddyVideoOne）
    register({
      name: 'generate_video',
      description: '生成短视频并保存为 MP4。每个新任务只提交一次，task id 立即落盘；轮询/下载中断后用 task_id 恢复，不重新计费提交。显式 provider/model 不会被替换。WorkBuddy 通道由本工具直连其官方网关（文生视频、首尾帧图生视频，或带参考图/参考视频/参考音频的参考模式），不需要、也不要再去调用 workbuddy_draw_video。尾帧与参考素材能不能用、每类最多几个，以所选模型在官方目录里的声明为准，不合声明会在提交前明确报错、不发请求。WorkBuddy 完成时结果带 credit 字段即为上游实际扣费，要如实转告用户；没有该字段就是上游没报，不要估算。',
      parameters: {
        prompt: { type: 'string', description: '画面描述：主体、动作、镜头、光线、风格。恢复任务时省略。' },
        provider: { type: 'string', description: '供应商 key（如 pool-custom-nachoneko、workbuddy）；省略则自动选择一次视频通道。' },
        model: { type: 'string', description: '视频模型 id，如 MiniMax-H3。省略用该供应商默认视频模型。' },
        seconds: { type: 'number', description: '时长（秒），默认 4；上限由供应商决定。' },
        aspect: { type: 'string', enum: ['9:16', '16:9', '1:1'], description: '画幅：OpenAI 风格通道映射到 size（9:16=720x1280 等）；WorkBuddy 通道作为 aspect_ratio 传上游（图生视频时按参考图定画幅）。默认 9:16。' },
        image: { type: 'string', description: '首帧图（可选）：WorkBuddy（首尾帧模式）与火山方舟（图生视频-首帧，宿主池 ark 供应商）支持；http(s) URL / 绝对路径 / data URI。传入即图生视频，视频从这张图开始动。' },
        last_image: { type: 'string', description: '尾帧图（可选，仅 WorkBuddy 通道）：形态同 image，视频过渡到这张图收尾。模型目录声明尾帧必须配首帧时，只给尾帧会在提交前报错。' },
        reference_images: { type: 'array', items: { type: 'string' }, description: '参考图（可选，仅 WorkBuddy 通道，参考模式）：角色图、场景图、道具图多张一起喂进去锁住外观，画面由 prompt 决定。每项形态同 image。张数上限与能否和首尾帧同用看模型目录声明。' },
        reference_videos: { type: 'array', items: { type: 'string' }, description: '参考视频（可选，仅 WorkBuddy 通道，参考模式）：动作 / 运镜 / 结构参考。每项为 http(s) URL（原样传）或本地路径 / file://（.mp4 / .mov / .webm / .mkv，读成 data URL）。' },
        reference_audios: { type: 'array', items: { type: 'string' }, description: '参考音频（可选，仅 WorkBuddy 通道，参考模式）：音色等声音参考。每项为 http(s) URL（原样传）或本地路径 / file://（.mp3 / .wav / .m4a / .aac / .ogg，读成 data URL）。部分模型要求参考音频必须搭配视觉素材。' },
        resolution: { type: 'string', description: '清晰度（可选，仅 WorkBuddy 通道），如 "720P" / "1080P"；省略用上游默认。' },
        task_id: { type: 'string', description: '恢复已提交任务的轮询与下载；传入后不会再次 POST，也不需要 prompt。' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const c = cfg()
        const dir = dirOf(c, 'video')
        await mkdir(dir, { recursive: true })
        const store = new VideoTaskStore(dir)
        const resumeId = typeof args?.task_id === 'string' ? args.task_id.trim() : ''
        const previous = resumeId ? await store.get(resumeId) : undefined
        if (resumeId && !previous) throw new Error(`generate_video: 本地账本找不到任务 ${resumeId}`)
        const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : ''
        if (!resumeId && !prompt) throw new Error('generate_video: 新任务需要 prompt；恢复任务请只传 task_id')
        await ensureVendorCache()
        const vendors = buildVendors(c)
        // WorkBuddy 保存条目只带图片模型，视频清单在官方实时目录里（tags 含
        // text-to-video / image-to-video）。目标可能是 workbuddy 时先把目录里的
        // 视频模型补进条目，否则 selectVideoVendor 永远选不中它。
        const wbVendor = vendors.find((v) => v.kind === 'workbuddy')
        const wbProviderArg = typeof args?.provider === 'string' ? args.provider.trim() : ''
        const wbTargeted = wbVendor && (!previous || previous.provider === wbVendor.key)
          && (!wbProviderArg || wbProviderArg === 'auto' || wbProviderArg === wbVendor.key)
        // 实时目录的完整条目（含 videoGeneration 能力声明），供选中模型后
        // 做尾帧/参考素材的提交前校验；拉不到就为空，校验按「未声明」处理。
        let wbCatalogModels = []
        if (wbTargeted) {
          try {
            const found = await vmgr.fetchWorkbuddyImageModels(AbortSignal.timeout(20_000))
            if (found.ok) {
              wbCatalogModels = found.models
              const vids = found.models
                .filter((m) => (Array.isArray(m?.tags) ? m.tags : []).some((t) => /text-to-video|image-to-video/iu.test(String(t))))
                .map((m) => m.id)
              if (vids.length) wbVendor.videos = [...new Set([...(wbVendor.videos || []), ...vids])]
            }
          } catch { /* 目录拉不到就按无视频模型处理，下面给出明确报错 */ }
        }
        const picked = selectVideoVendor(vendors, {
          previous, provider: args?.provider, model: args?.model, configured: c.defaultProvider,
        })
        const vendor = picked.vendor
        const videoModels = picked.videoModels
        if (!vendor) throw new Error(`generate_video: 找不到视频供应商 ${picked.want}；未切换其它供应商`)
        const requestedModel = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : ''
        if (requestedModel && videoModels(vendor).length && !videoModels(vendor).includes(requestedModel)) throw new Error(`generate_video: ${vendor.key} 未声明视频模型 ${requestedModel}；未改用默认模型`)
        const model = previous?.model || requestedModel || videoModels(vendor)[0] || vendor.model
        const key = vendor.free ? undefined : resolveKey(vendor, c)
        if (!vendor.free && !key) throw new Error(vendor.kind === 'workbuddy'
          ? 'generate_video: WorkBuddy 未登录（vault 里没有可用 token），请先在 WorkBuddy 客户端登录'
          : `generate_video: ${vendor.key} 缺 key`)
        const aspect = typeof args?.aspect === 'string' ? args.aspect : '9:16'
        const size = VIDEO_SIZES[aspect] || VIDEO_SIZES['9:16']
        const seconds = Number.isFinite(Number(args?.seconds)) ? Number(args.seconds) : 4
        // 图生视频（首帧参考图）目前只有 WorkBuddy 通道接了；其它通道明确拒绝、
        // 不静默忽略。恢复任务不重复处理参考图。
        const isWorkbuddy = vendor.kind === 'workbuddy'
        const isArk = !isWorkbuddy && isArkVideoVendor(vendor)
        let refImage
        if (!resumeId && typeof args?.image === 'string' && args.image.trim() !== '') {
          if (!isWorkbuddy && !isArk) throw new Error(`generate_video: ${vendor.key} 不支持参考图（图生视频），未提交`)
          refImage = await refToImageArg(args.image)
        }
        // 尾帧与参考素材（参考模式）同样只有 WorkBuddy 通道接了：先逐个把
        // 入参规整成上游形态（图走 refToImageArg；视频/音频走 refToMediaArg），
        // 目录声明校验在 generateWorkbuddyVideoOne 提交前做。其它通道传了
        // 这些参数明确拒绝；恢复任务不重复处理。
        let lastImage, refImages, refVideos, refAudios
        if (!resumeId) {
          const lastRaw = typeof args?.last_image === 'string' && args.last_image.trim() !== '' ? args.last_image : undefined
          const refImgsRaw = asRefList(args?.reference_images, 'reference_images')
          const refVidsRaw = asRefList(args?.reference_videos, 'reference_videos')
          const refAudsRaw = asRefList(args?.reference_audios, 'reference_audios')
          if (lastRaw !== undefined || refImgsRaw || refVidsRaw || refAudsRaw) {
            if (!isWorkbuddy) throw new Error(`generate_video: ${vendor.key} 不支持尾帧/参考素材（仅 WorkBuddy 通道），未提交`)
            if (lastRaw !== undefined) lastImage = await refToImageArg(lastRaw)
            if (refImgsRaw) { refImages = []; for (const ref of refImgsRaw) refImages.push(await refToImageArg(ref)) }
            if (refVidsRaw) { refVideos = []; for (const ref of refVidsRaw) refVideos.push(await refToMediaArg(ref, 'video')) }
            if (refAudsRaw) { refAudios = []; for (const ref of refAudsRaw) refAudios.push(await refToMediaArg(ref, 'audio')) }
          }
        }
        const wbModelConfig = isWorkbuddy ? wbCatalogModels.find((m) => m.id === model)?.videoGeneration : undefined
        const resolution = typeof args?.resolution === 'string' && args.resolution.trim() ? args.resolution.trim() : undefined
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const path = previous?.path || join(dir, `video-${stamp}-${randomUUID().slice(0, 4)}.mp4`)
        if (previous?.status === 'completed') {
          try { const info = await stat(path); if (info.isFile()) return { path, provider: vendor.key, model, bytes: info.size, taskId: resumeId, resumed: true, hint: '任务此前已完成' } } catch {}
        }
        const timeoutMs = 10 * 60 * 1000
        const signal = AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(timeoutMs)])
        const out = isWorkbuddy
          ? await generateWorkbuddyVideoOne({ vendor, model, prompt, seconds, aspect, resolution, image: refImage, lastImage, referenceImages: refImages, referenceVideos: refVideos, referenceAudios: refAudios, modelConfig: wbModelConfig, signal, store, path, taskId: resumeId || undefined, timeoutMs })
          : isArk
            ? await generateArkVideoOne({ vendor, model, key, prompt, seconds, ratio: aspect, resolution: arkResolution(resolution), image: refImage, signal, store, path, taskId: resumeId || undefined, timeoutMs })
            : await generateVideoOne({ vendor, model, key, prompt, seconds, size, signal, store, path, taskId: resumeId || undefined, timeoutMs })
        await writeFileAtomic(path, out.bytes)
        await store.put({ ...previous, id: out.id, provider: vendor.key, model, path, status: 'completed' })
        return {
          path, provider: vendor.key, model, seconds, aspect, bytes: out.bytes.byteLength, taskId: out.id, resumed: Boolean(resumeId),
          ...(Number.isFinite(out.credit) ? { credit: { total: out.credit, source: 'workbuddy' } } : {}),
          hint: `已保存：${path}（${vendor.key}/${model}，${seconds}s${aspect ? ` · ${aspect}` : ''}）` + (Number.isFinite(out.credit) ? `；本轮消耗 ${out.credit} 积分（WorkBuddy，上游返回）` : ''),
        }
      },
    })

    // 工具 6：语音合成（Edge TTS，免费、无需 key）
    register({
      name: 'generate_audio',
      description: '把文字合成语音并存成 mp3（Edge TTS，免费、无需 API key，走本机 python3 -m edge_tts）。适合旁白、角色台词、短视频配音。返回绝对路径，文件在输出目录里。',
      parameters: {
        text: { type: 'string', required: true, description: '要朗读的文字。建议单次不超过 2000 字，长文分段。' },
        voice: { type: 'string', description: `音色 id，默认 zh-CN-XiaoxiaoNeural。常用：${AUDIO_VOICES.map((v) => v.id).join(' / ')}` },
        rate: { type: 'string', description: '语速，如 "+10%" / "-10%"，默认 "+0%"' },
        volume: { type: 'string', description: '音量，如 "+20%" / "-10%"，默认 "+0%"' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        const text = typeof args?.text === 'string' ? args.text.trim() : ''
        if (!text) throw new Error('generate_audio: text 不能为空')
        const voice = typeof args?.voice === 'string' && args.voice.trim() ? args.voice.trim() : 'zh-CN-XiaoxiaoNeural'
        const rate = typeof args?.rate === 'string' && args.rate.trim() ? args.rate.trim() : '+0%'
        const volume = typeof args?.volume === 'string' && args.volume.trim() ? args.volume.trim() : '+0%'
        const c = cfg()
        const dir = dirOf(c, 'audio')
        await mkdir(dir, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const name = `tts-${stamp}-${randomUUID().slice(0, 4)}.mp3`
        const path = join(dir, name)
        const tmp = `${path}.${randomUUID()}.tmp`
        try {
          await runEdgeTts({ text, voice, rate, volume, out: tmp, signal: exec?.signal })
          await rename(tmp, path)
        } catch (error) {
          await rm(tmp, { force: true }).catch(() => {})
          throw error
        }
        const bytes = (await readFile(path)).byteLength
        return { path, voice, bytes, text: text.slice(0, 60), hint: `已保存：${path}` }
      },
    })

  })

  // 画师（原生侧）：模型列表面板与可用性探测。
  // 由 imagegen 统一注册，避免多处维护模型清单。
  try { installPicker(ctx) } catch (error) { ctx.logger?.warn?.('imagegen: picker 安装失败: %s', String(error?.message ?? error)) }

  ctx.inject(['settings'], (settingsCtx) => {
    // auto: true 表示允许在 App 的「插件管理 → 设置」中编辑本插件配置。
    settingsCtx.effect(() => settingsCtx.settings.configure({ auto: true }, ctx.fiber))
  })
}

export function normalizeCustomProviders(raw) {
  const m = new Map()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return m
  for (const [k, v] of Object.entries(raw)) if (v && typeof v === 'object' && v.baseUrl && v.model) m.set(k, v)
  return m
}
export function normalizeEndpoint(raw) {
  const v = String(raw || '').trim().replace(/\/+$/u, '')
  if (!v) return v
  if (/\/images\/generations$/iu.test(v)) return v
  if (/\/v\d+$/iu.test(v)) return `${v}/images/generations`
  return `${v}/v1/images/generations`
}
export function describeProviders(config) {
  return buildVendors({ ...cfgLike(config) }).map((v) => `${v.key} (${v.kind}) ${v.model} @ ${v.endpoint}`)
}
function cfgLike(config) {
  return {
    apiKeys: unbox(config?.apiKeys, {}), baseUrls: unbox(config?.baseUrls, {}),
    models: unbox(config?.models, {}), customProviders: unbox(config?.customProviders, {}),
    priority: unbox(config?.priority, []), disabledVendors: unbox(config?.disabledVendors, []),
    pollinationsEnabled: unbox(config?.pollinationsEnabled, true),
  }
}
// 离线回归测试入口；不会注册工具，也不会自行发起网络请求。
export const __test = {
  fetchRetry, buildChain, generateOne, generateVideoOne, generateArkVideoOne, generateWorkbuddyVideoOne, refToImageArg, refToMediaArg, validateWorkbuddyVideoInputs, selectVideoVendor, isArkVideoVendor,
  resolveTarget, assertSafeUrl, openDownload, readResponseBytes, strictType, isLoopbackRequest,
}
export default { name, inject, apply, Config }
