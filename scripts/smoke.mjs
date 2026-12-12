// 离线回归：不访问真实供应商、不消耗积分。运行：npm run smoke
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { registerHooks } from 'node:module'
import { runInNewContext } from 'node:vm'

// 临时目录走系统 tmpdir，不写死任何部署专用路径（如 /root/workspace）。
const root = await mkdtemp(join(tmpdir(), '.imagegen-smoke-'))
const home = join(root, 'home')
process.env.DSH_HOME = home
process.env.DSH_WORKSPACE = root

// index.js 的 peer 依赖在真实宿主中注入；离线测试只保留其链式 schema/工具形状。
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@deepseek-ai/dsh-tools') return { url: stub('export const defineTool = (x) => x'), shortCircuit: true }
    if (specifier === '@deepseek-ai/schemastery') return { url: stub(`
      const chain = () => new Proxy(function(){}, { get: (_t, _k) => chain(), apply: () => chain() })
      const Schema = chain()
      export default Schema
    `), shortCircuit: true }
    return next(specifier, context)
  },
})

const enh = await import('../lib/enhance.mjs')
const vmgr = await import('../lib/vendors.mjs')
const { VideoTaskStore } = await import('../lib/tasks.mjs')
const imagegen = await import('../lib/index.js')
const picker = await import('../lib/picker.mjs')
const T = imagegen.__test
const tests = []
async function test(name, fn) { await fn(); tests.push(name); console.log(`ok ${tests.length} - ${name}`) }

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const MP4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])
let postCount = 0, getCount = 0, videoPosts = 0, redirectPosts = 0
const server = createServer((req, res) => {
  if (req.url === '/post') { postCount += 1; res.writeHead(500); res.end('no'); return }
  if (req.url === '/get') { getCount += 1; res.writeHead(getCount < 3 ? 500 : 200); res.end('ok'); return }
  if (req.url === '/v1/videos' && req.method === 'POST') { videoPosts += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'job-1' })); return }
  if (req.url === '/v1/videos/job-1') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ status: 'completed' })); return }
  if (req.url === '/v1/videos/job-1/content') { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(Buffer.from(MP4)); return }
  if (req.url === '/ark.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(Buffer.from(MP4)); return }
  if (req.url === '/redir') { res.writeHead(302, { location: '/image' }); res.end(); return }
  if (req.url === '/post-redir' && req.method === 'POST') { res.writeHead(307, { location: '/post-final' }); res.end(); return }
  if (req.url === '/post-final' && req.method === 'POST') { redirectPosts += 1; res.writeHead(200); res.end('ok'); return }
  if (req.url === '/image') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.from(PNG)); return }
  res.writeHead(404); res.end('not found')
})
await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

try {
  await test('元数据与名称分类：图片、视频、文本不串区', () => {
    assert.equal(enh.classifyMediaModel({ id: 'x', modalities: { output: ['image'] } }), 'image')
    assert.equal(enh.classifyMediaModel({ id: 'x-image', tags: ['text-to-video'] }), 'video')
    assert.equal(enh.classifyMediaModel('MiniMax-H3'), 'video')
    assert.equal(enh.classifyMediaModel('deepseek-chat'), undefined)
    assert.equal(enh.classifyMediaModel('doubao-seed3d-2-0'), 'other')
    assert.equal(enh.classifyMediaModel('doubao-seed-audio-1-5'), 'other')
    assert.deepEqual(new Set(enh.pickImageModels([{ id: 'x', tags: ['text-to-image'] }, 'gpt-image-2'])), new Set(['x', 'gpt-image-2']))
  })

  await test('WorkBuddy 改图已接通 /v2/images/edits，supportsImage 放行', () => {
    assert.equal(enh.supportsImage({ kind: 'workbuddy' }, 'hunyuan-image-3.0-edit'), true)
    assert.equal(enh.supportsImage({ kind: 'openai' }, 'doubao-seedream-4-0'), true)
    const req = enh.buildRequest({ kind: 'pollinations', model: 'flux' }, { prompt: 'x', model: 'turbo' })
    assert.match(req.endpoint, /model=turbo/)
    assert.doesNotMatch(req.endpoint, /nologo/)
  })

  await test('POST/计费请求只发一次；普通 GET 查询才可重试', async () => {
    const post = await T.fetchRetry(`${base}/post`, { method: 'POST' })
    assert.equal(post.status, 500)
    assert.equal(postCount, 1)
    const get = await T.fetchRetry(`${base}/get`, { method: 'GET' })
    assert.equal(get.status, 200)
    assert.equal(getCount, 3)
  })

  await test('POST 遇 307 不自动跟随，提交体不会被重发第二次', async () => {
    const r = await T.fetchRetry(`${base}/post-redir`, { method: 'POST', body: '{}' })
    assert.equal(r.status, 307)
    assert.equal(redirectPosts, 0)
  })

  await test('视频供应商按 defaultProvider 选择，显式 provider 优先，缺省才取第一家', () => {
    const list = [
      { key: 'other-a', models: ['MiniMax-H3'] },
      { key: 'wanted-b', models: ['MiniMax-H3'] },
    ]
    assert.equal(T.selectVideoVendor(list, { configured: 'wanted-b' }).vendor.key, 'wanted-b')
    assert.equal(T.selectVideoVendor(list, { provider: 'other-a', configured: 'wanted-b' }).vendor.key, 'other-a')
    assert.equal(T.selectVideoVendor(list, { configured: 'auto' }).vendor.key, 'other-a')
    const restored = T.selectVideoVendor(list, { previous: { provider: 'wanted-b' }, provider: 'other-a' })
    assert.equal(restored.vendor.key, 'wanted-b')
    assert.equal(T.selectVideoVendor([{ key: 'x', models: ['text-model'] }], { configured: 'x' }).vendor, undefined)
    // 名字看不出来的视频模型只认 v.videos
    const meta = [{ key: 'pool-v', models: ['H3'], videos: ['H3'] }]
    assert.deepEqual(T.selectVideoVendor(meta, { model: 'H3' }).vendor?.key, 'pool-v')
  })

  await test('IPv6/映射地址拦截，localhost 下载按 DNS 结果固定连接', async () => {
    assert.equal((await T.resolveTarget('::1')).kind, 'private')
    assert.equal((await T.resolveTarget('::ffff:127.0.0.1')).kind, 'private')
    assert.equal((await T.resolveTarget('fc00::1')).kind, 'private')
    // fake-ip（198.18.0.0/15）：代理接管本机 DNS 时所有域名都落到这一段，
    // 不能当内网拦，否则上游返回的图床地址一个都下不来。
    assert.equal((await T.resolveTarget('198.18.0.64')).kind, 'fakeip')
    assert.equal((await T.resolveTarget('198.19.255.254')).kind, 'fakeip')
    assert.equal((await T.resolveTarget('10.0.0.5')).kind, 'private')
    assert.equal((await T.resolveTarget('192.168.1.1')).kind, 'private')
    assert.equal((await T.resolveTarget('127.0.0.1')).kind, 'private')
    await assert.rejects(() => T.assertSafeUrl('http://10.0.0.5/x', false), /内网/)
    await T.assertSafeUrl('http://198.18.0.64/x', false)
    await assert.rejects(() => T.assertSafeUrl('http://[::1]/x', false))
    const r = await T.openDownload(`http://localhost:${port}/redir`, true)
    const bytes = await T.readResponseBytes(r, 1024, 'fixture')
    assert.equal(T.strictType(bytes), 'image/png')
  })

  await test('HTTP 管理路由同时校验真实远端地址与精确 Host', () => {
    const req = (remoteAddress, host) => ({ socket: { remoteAddress }, headers: { host } })
    assert.equal(T.isLoopbackRequest(req('127.0.0.1', 'localhost:3080')), true)
    assert.equal(T.isLoopbackRequest(req('127.0.0.1', 'localhost.evil')), false)
    assert.equal(T.isLoopbackRequest(req('8.8.8.8', 'localhost:3080')), false)
    assert.equal(T.isLoopbackRequest(req('::ffff:127.0.0.1', '127.0.0.1:3080')), true)
  })

  await test('参考图目录、类型与大小校验', async () => {
    await assert.rejects(() => T.refToImageArg('/etc/passwd'), /工作区/)
    const file = join(root, 'ref.png')
    await writeFile(file, PNG)
    const value = await T.refToImageArg(file)
    assert.match(value, /^data:image\/png;base64,/)
    await assert.rejects(() => T.refToImageArg('data:image/png;base64,bm90LXBuZw=='), /格式/)
  })

  const vendors = [
    { key: 'fixture-a', id: 'fixture-a', name: 'Fixture A', kind: 'openai', baseUrl: `${base}/v1`, endpoint: `${base}/v1/images/generations`, model: 'shared-image', models: ['shared-image', 'flux-a'], free: true, enabled: true, order: 0 },
    { key: 'fixture-b', id: 'fixture-b', name: 'Fixture B', kind: 'openai', baseUrl: `${base}/v2`, endpoint: `${base}/v2/images/generations`, model: 'MiniMax-H3', models: ['shared-image', 'MiniMax-H3'], free: true, enabled: true, order: 1 },
  ]
  await vmgr.saveVendors(vendors)

  await test('provider/model 严格匹配，auto+model 不落到其它网关', async () => {
    const explicit = await T.buildChain({ disabledVendors: [], priority: [] }, 'fixture-a', 'explicit-image')
    assert.equal(explicit.length, 1)
    assert.equal(explicit[0].vendor.key, 'fixture-a')
    assert.equal(explicit[0].model, 'explicit-image')
    const byModel = await T.buildChain({ disabledVendors: [], priority: [] }, 'auto', 'shared-image')
    assert.equal(byModel.length, 1)
    assert.equal(byModel[0].vendor.key, 'fixture-a')
    const absent = await T.buildChain({ disabledVendors: [], priority: [] }, 'auto', 'not-declared-image')
    assert.equal(absent.length, 0)
    const wrongMedia = await T.buildChain({ disabledVendors: [], priority: [] }, 'fixture-b', 'MiniMax-H3')
    assert.equal(wrongMedia.length, 0)
  })

  await test('宿主池同 host 只保留 web/凭据优先的一条', () => {
    const pool = [
      { key: 'web-first', baseUrl: 'https://same.example/v1' },
      { key: 'file-second', baseUrl: 'https://same.example/v1' },
    ]
    const merged = vmgr.__test.mergeHostPool([{ key: 'pool-old', baseUrl: 'https://same.example/v1' }], pool)
    assert.equal(merged.length, 1)
    assert.equal(merged[0].key, 'web-first')
  })

  await test('Pollinations 的 GET 生成也只提交一次', async () => {
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = async () => { calls += 1; return new Response('limited', { status: 429 }) }
    try {
      await assert.rejects(() => T.generateOne({ vendor: { kind: 'pollinations', key: 'pollinations', model: 'flux', models: ['flux'], free: true }, model: 'flux' }, { prompt: 'x', aspect: '1:1', quality: 'standard' }), /429/)
      assert.equal(calls, 1)
    } finally { globalThis.fetch = originalFetch }
  })

  await test('视频 task id 先落盘，恢复轮询不再次 POST，MP4 有限长校验', async () => {
    const store = new VideoTaskStore(join(root, 'out'))
    const vendor = { key: 'fixture-video', kind: 'openai', baseUrl: `${base}/v1`, model: 'MiniMax-H3', free: true }
    const options = { vendor, model: 'MiniMax-H3', prompt: 'x', seconds: 4, size: '720x1280', signal: AbortSignal.timeout(2000), store, path: join(root, 'out', 'v.mp4'), timeoutMs: 1000, pollMs: 1 }
    const first = await T.generateVideoOne(options)
    assert.equal(first.id, 'job-1')
    assert.equal(videoPosts, 1)
    assert.ok(T.strictType(first.bytes) === undefined)
    assert.equal((await store.get('job-1')).status, 'downloaded')
    await T.generateVideoOne({ ...options, prompt: '', taskId: 'job-1' })
    assert.equal(videoPosts, 1)
  })

  // WorkBuddy 直连用例共用的假 vault（token 只在测试进程内有效）。
  const writeFakeWorkbuddyVault = async () => {
    const vaultDir = join(home, 'workbuddy-vault', 'cn')
    await mkdir(vaultDir, { recursive: true })
    await writeFile(join(vaultDir, 'test.json'), JSON.stringify({ auth: { accessToken: 'wb-test-token', domain: '' }, account: { uid: 'u-test' } }))
  }

  await test('WorkBuddy 视频直连：提交→账本→轮询→落盘，积分按返回播报，恢复不重提', async () => {
    await writeFakeWorkbuddyVault()
    const originalFetch = globalThis.fetch
    let submits = 0, polls = 0, submitBody
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u === 'https://copilot.tencent.com/v2/videos/generations') {
        submits += 1
        submitBody = JSON.parse(init.body)
        return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { id: 'wb-job-1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (u === 'https://copilot.tencent.com/v2/videos/tasks') {
        polls += 1
        assert.equal(JSON.parse(init.body).task_id, 'wb-job-1')
        const payload = polls < 2
          ? { code: 0, data: { status: 'processing' } }
          : { code: 0, data: { status: 'completed', data: [{ url: 'https://cdn.example/wb.mp4' }], usage: { credit: 33.5 } } }
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`未预期的请求：${u}`)
    }
    try {
      const store = new VideoTaskStore(join(root, 'out'))
      const vendor = { key: 'workbuddy', kind: 'workbuddy' }
      const download = async () => new Response(Buffer.from(MP4), { status: 200, headers: { 'content-type': 'video/mp4' } })
      const options = { vendor, model: 'kling-video-v3', prompt: '猫在月台上散步', seconds: 5, aspect: '16:9', resolution: '720P', signal: AbortSignal.timeout(5000), store, path: join(root, 'out', 'wb.mp4'), timeoutMs: 5000, pollMs: 1, download }
      const first = await T.generateWorkbuddyVideoOne(options)
      assert.equal(first.id, 'wb-job-1')
      assert.equal(first.credit, 33.5)
      assert.equal(submits, 1)
      assert.equal(submitBody.model, 'kling-video-v3')
      assert.equal(submitBody.seconds, 5)
      assert.equal(submitBody.extra_parameters.resolution, '720P')
      assert.equal(submitBody.extra_parameters.aspect_ratio, '16:9')
      assert.equal((await store.get('wb-job-1')).status, 'downloaded')
      const resumed = await T.generateWorkbuddyVideoOne({ ...options, prompt: '', taskId: 'wb-job-1' })
      assert.equal(resumed.id, 'wb-job-1')
      assert.equal(submits, 1)
    } finally { globalThis.fetch = originalFetch }
  })

  await test('WorkBuddy 改图走 /v2/images/edits，b64 结果与积分都带回', async () => {
    await writeFakeWorkbuddyVault()
    const originalFetch = globalThis.fetch
    let editUrl, editBody
    const pngB64 = Buffer.from(PNG).toString('base64')
    globalThis.fetch = async (url, init = {}) => {
      editUrl = String(url)
      editBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ code: 0, data: { data: [{ b64_json: pngB64 }] }, usage: { credit: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      const out = await T.generateOne(
        { vendor: { kind: 'workbuddy', key: 'workbuddy', model: 'hunyuan-image-v3.0-art', models: ['hunyuan-image-v3.0-art'] }, model: 'hunyuan-image-v3.0-art' },
        { prompt: '把背景换成海边', aspect: '1:1', quality: 'standard', image: `data:image/png;base64,${pngB64}` },
      )
      assert.equal(editUrl, 'https://copilot.tencent.com/v2/images/edits')
      assert.deepEqual(editBody.image, [`data:image/png;base64,${pngB64}`])
      assert.equal(out.length, 1)
      assert.equal(out.credit, 2)
    } finally { globalThis.fetch = originalFetch }
  })

  await test('参考视频/音频规整：URL 原样、本地按扩展名转 data URL、非法输入提交前拒绝', async () => {
    assert.equal(await T.refToMediaArg('https://cdn.example/ref.mp4', 'video'), 'https://cdn.example/ref.mp4')
    const mp3 = join(root, 'ref.mp3')
    await writeFile(mp3, Buffer.from([0x49, 0x44, 0x33, 1, 2, 3]))
    const audioData = await T.refToMediaArg(mp3, 'audio')
    assert.match(audioData, /^data:audio\/mpeg;base64,/)
    const mov = join(root, 'ref.mov')
    await writeFile(mov, Buffer.from([0, 0, 0, 1]))
    assert.match(await T.refToMediaArg(mov, 'video'), /^data:video\/quicktime;base64,/)
    await assert.rejects(() => T.refToMediaArg(join(root, 'ref.txt'), 'video'), /文件类型不认识/)
    const outsideDir = await mkdtemp(join(tmpdir(), '.imagegen-smoke-outside-'))
    const outsideMp3 = join(outsideDir, 'outside.mp3')
    await writeFile(outsideMp3, Buffer.from([1, 2, 3]))
    await assert.rejects(() => T.refToMediaArg(outsideMp3, 'audio'), /路径须位于/)
    await rm(outsideDir, { recursive: true, force: true })
    await assert.rejects(() => T.refToMediaArg('data:image/png;base64,AAAA', 'audio'), /data URL 格式不对/)
    await assert.rejects(() => T.refToMediaArg('', 'video'), /不能为空/)
  })

  await test('WorkBuddy 视频带尾帧与参考素材：payload 按桥接契约组装，积分带回', async () => {
    await writeFakeWorkbuddyVault()
    const originalFetch = globalThis.fetch
    let submitBody
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u === 'https://copilot.tencent.com/v2/videos/generations') {
        submitBody = JSON.parse(init.body)
        return new Response(JSON.stringify({ code: 0, msg: 'ok', data: { id: 'wb-job-2' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (u === 'https://copilot.tencent.com/v2/videos/tasks') {
        return new Response(JSON.stringify({ code: 0, data: { status: 'completed', data: [{ url: 'https://cdn.example/wb2.mp4' }], usage: { credit: 41 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`未预期的请求：${u}`)
    }
    try {
      const store = new VideoTaskStore(join(root, 'out'))
      const vendor = { key: 'workbuddy', kind: 'workbuddy' }
      const download = async () => new Response(Buffer.from(MP4), { status: 200, headers: { 'content-type': 'video/mp4' } })
      const frame = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
      const audioData = 'data:audio/mpeg;base64,SUQzAQ=='
      const out = await T.generateWorkbuddyVideoOne({
        vendor, model: 'kling-video-v3', prompt: '角色走过街道', seconds: 5, aspect: '16:9', resolution: '720P',
        image: frame, lastImage: frame,
        referenceImages: [frame], referenceVideos: ['https://cdn.example/ref.mp4'], referenceAudios: [audioData],
        modelConfig: { maxReferenceImages: 2, maxReferenceVideos: 1, maxReferenceAudios: 1, maxReferenceMaterials: 3, allowMixedReferenceMaterials: true },
        signal: AbortSignal.timeout(5000), store, path: join(root, 'out', 'wb2.mp4'), timeoutMs: 5000, pollMs: 1, download,
      })
      assert.equal(out.id, 'wb-job-2')
      assert.equal(out.credit, 41)
      assert.equal(submitBody.image_url, frame)
      assert.equal(submitBody.last_image_url, frame)
      assert.deepEqual(submitBody.reference_images, [{ image_url: frame }])
      assert.deepEqual(submitBody.reference_videos, [{ video_url: 'https://cdn.example/ref.mp4' }])
      assert.deepEqual(submitBody.reference_audios, [{ audio_url: audioData }])
      // 有帧时画幅由输入图决定，不传 aspect_ratio（与桥接口径一致）。
      assert.equal(submitBody.extra_parameters.aspect_ratio, undefined)
      assert.equal(submitBody.extra_parameters.resolution, '720P')
      assert.equal((await store.get('wb-job-2')).status, 'downloaded')
    } finally { globalThis.fetch = originalFetch }
  })

  await test('火山方舟视频：首帧图走 content.image_url，提交体符合方舟契约，恢复不重提', async () => {
    const originalFetch = globalThis.fetch
    let submits = 0, polls = 0, submitBody
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u === 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks') {
        submits += 1
        submitBody = JSON.parse(init.body)
        return new Response(JSON.stringify({ id: 'cgt-1' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (u === 'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/cgt-1') {
        polls += 1
        const payload = polls < 2
          ? { status: 'running' }
          : { status: 'succeeded', content: { video_url: 'https://cdn.example/ark.mp4' } }
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`未预期的请求：${u}`)
    }
    try {
      const store = new VideoTaskStore(join(root, 'out'))
      const vendor = { key: 'pool-custom-ark-cn-beijing-volces', kind: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', videos: ['doubao-seedance-2-5-flash-261115'] }
      assert.equal(T.isArkVideoVendor(vendor), true)
      assert.equal(T.isArkVideoVendor({ baseUrl: 'https://api.openai.com/v1' }), false)
      const options = {
        vendor, model: 'doubao-seedance-2-5-flash-261115', key: 'ark-test', prompt: '海边玩水，看镜头微笑', seconds: 4,
        ratio: '9:16', resolution: '720p', image: 'data:image/jpeg;base64,QUJD',
        download: async () => new Response(Buffer.from(MP4), { status: 200, headers: { 'content-type': 'video/mp4' } }),
        signal: AbortSignal.timeout(5000), store, path: join(root, 'out', 'ark.mp4'), timeoutMs: 5000, pollMs: 1,
      }
      const first = await T.generateArkVideoOne(options)
      assert.equal(first.id, 'cgt-1')
      assert.equal(submits, 1)
      assert.equal(submitBody.model, 'doubao-seedance-2-5-flash-261115')
      // 首帧模式方舟不接受 ratio（跟随首帧图），必须不传
      assert.equal(submitBody.ratio, undefined)
      assert.equal(submitBody.duration, 4)
      assert.equal(submitBody.resolution, '720p')
      assert.equal(submitBody.watermark, false)
      assert.deepEqual(submitBody.content[0], { type: 'text', text: '海边玩水，看镜头微笑' })
      assert.deepEqual(submitBody.content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' }, role: 'first_frame' })
      assert.equal((await store.get('cgt-1')).status, 'downloaded')
      await T.generateArkVideoOne({ ...options, prompt: '', image: undefined, taskId: 'cgt-1' })
      assert.equal(submits, 1)
      // 纯文生视频才带 ratio
      submits = 0
      await T.generateArkVideoOne({ ...options, image: undefined, taskId: '' }).catch(() => {})
      assert.equal(submitBody.ratio, '9:16')
    } finally { globalThis.fetch = originalFetch }
  })

  await test('WorkBuddy 视频参考素材不合目录声明时提交前拒绝，零请求发出', async () => {
    await writeFakeWorkbuddyVault()
    const originalFetch = globalThis.fetch
    let submits = 0
    globalThis.fetch = async () => { submits += 1; throw new Error('不应发请求') }
    try {
      const store = new VideoTaskStore(join(root, 'out'))
      const vendor = { key: 'workbuddy', kind: 'workbuddy' }
      const baseOpts = { vendor, model: 'kling-video-v3', prompt: 'x', seconds: 5, signal: AbortSignal.timeout(5000), store, path: join(root, 'out', 'wb3.mp4'), timeoutMs: 5000, pollMs: 1 }
      const frame = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
      // 目录没声明支持参考图 → 按 0 处理，直接拒。
      await assert.rejects(() => T.generateWorkbuddyVideoOne({ ...baseOpts, referenceImages: [frame], modelConfig: {} }), /没有声明支持参考图/)
      // 声明了尾帧必须配首帧 → 只给尾帧拒。
      await assert.rejects(() => T.generateWorkbuddyVideoOne({ ...baseOpts, lastImage: frame, modelConfig: { lastFrameRequiresFirstFrame: true } }), /必须同时给首帧/)
      // 超过声明的张数上限 → 拒，不静默丢多出的。
      await assert.rejects(() => T.generateWorkbuddyVideoOne({ ...baseOpts, referenceVideos: ['https://cdn.example/a.mp4', 'https://cdn.example/b.mp4'], modelConfig: { maxReferenceVideos: 1 } }), /最多收 1 个参考视频/)
      assert.equal(submits, 0)
    } finally { globalThis.fetch = originalFetch }
  })

  await test('WorkBuddy 多图改图：images 全部参考图以数组发往 /v2/images/edits', async () => {
    await writeFakeWorkbuddyVault()
    const originalFetch = globalThis.fetch
    let editUrl, editBody
    const pngB64 = Buffer.from(PNG).toString('base64')
    const dataUrl = `data:image/png;base64,${pngB64}`
    globalThis.fetch = async (url, init = {}) => {
      editUrl = String(url)
      editBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ code: 0, data: { data: [{ b64_json: pngB64 }] }, usage: { credit: 3 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    try {
      const out = await T.generateOne(
        { vendor: { kind: 'workbuddy', key: 'workbuddy', model: 'hunyuan-image-v3.0-art', models: ['hunyuan-image-v3.0-art'] }, model: 'hunyuan-image-v3.0-art' },
        { prompt: '把两张图里的人物放进同一间教室', aspect: '1:1', quality: 'standard', images: [dataUrl, dataUrl] },
      )
      assert.equal(editUrl, 'https://copilot.tencent.com/v2/images/edits')
      assert.deepEqual(editBody.image, [dataUrl, dataUrl])
      assert.equal(out.length, 1)
      assert.equal(out.credit, 3)
    } finally { globalThis.fetch = originalFetch }
  })

  await test('任务账本与供应商配置并发写入不丢更新', async () => {
    const store = new VideoTaskStore(join(root, 'out'))
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.put({ id: `t${i}`, provider: 'p', model: 'm', status: 'submitted' })))
    assert.equal((await store.list()).filter((x) => /^t\d+$/.test(x.id)).length, 20)
    await Promise.all(vendors.map((v) => vmgr.mutateVendors((list) => {
      const hit = list.find((x) => x.key === v.key)
      if (hit) hit.note = `updated-${v.key}`
      return list
    })))
    const saved = JSON.parse(await readFile(vmgr.VENDOR_FILE, 'utf8'))
    for (const v of vendors) assert.equal(saved.vendors.find((x) => x.key === v.key).note, `updated-${v.key}`)
    assert.equal((await stat(vmgr.VENDOR_FILE)).mode & 0o777, 0o600)
  })

  await test('原生面板按图片/视频/语音分区，供应商折叠块内直接可选模型', async () => {
    const debug = await picker.pickerDebugRefresh()
    assert.deepEqual(debug.media.sections.map((x) => x.key), ['image', 'video', 'audio'])
    const images = debug.media.sections[0]
    for (const key of ['fixture-a', 'fixture-b']) {
      const group = images.groups.find((x) => x.key === key)
      assert.ok(group, key)
      assert.ok(group.rows.some((x) => x.title === 'shared-image'))
      assert.ok(group.rows.every((x) => x.action?.args?.provider === key))
    }
    const video = debug.media.sections[1]
    assert.ok(video.groups.some((x) => x.key === 'fixture-b' && x.rows.some((r) => r.title === 'MiniMax-H3')))
    assert.equal(debug.media.sections[2].groups[0].key, 'edge-tts')
    assert.ok(images.groups.every((g) => !g.rows.some((r) => r.title === 'MiniMax-H3')))
    const view = picker.pickerDebugView()
    // 供应商必须是折叠块（点开就是模型列表），不能再是需要先点一下的胶囊。
    const collapsibles = []
    const collect = (value) => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) { for (const item of value) collect(item); return }
      if (value.type === 'collapsible') collapsibles.push(value)
      for (const child of Object.values(value)) collect(child)
    }
    collect(view)
    // 设置页的「基本 / 高级」也是折叠块，这里只校验装着模型列表的那些。
    const modelBlocks = collapsibles.filter((b) => b.children?.[0]?.type === 'list')
    assert.ok(modelBlocks.length >= 3, `模型折叠块 ${modelBlocks.length} < 3`)
    for (const block of modelBlocks) {
      assert.match(block.label, / · \d+$/u, '折叠块标题应带模型数量')
      assert.ok(block.children[0].items.every((x) => x.action?.id === 'pick'), '列表项应直接可选')
    }
    assert.equal(modelBlocks[0].expanded, true, '每区第一家默认展开')
    assert.ok(!JSON.stringify(view).includes('provider:image'), '不应再有供应商胶囊 action')
    let nodes = 0
    const walk = (value) => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) { for (const item of value) walk(item); return }
      if (typeof value.type === 'string') nodes += 1
      for (const child of Object.values(value)) walk(child)
    }
    walk(view)
    assert.ok(nodes <= 120, `原生节点 ${nodes} > 120`)
    assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 32 * 1024, '原生视图超过 32KiB')
  })

  await test('网页 customProviders 密钥不回显，保存时保留原密钥', async () => {
    const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
    let definition
    runInNewContext(source, { window: { __ModuleLoader__: { load: (value) => { definition = value } } } })
    const react = { createElement: () => null, useEffect: () => {}, useRef: () => ({ current: undefined }), useState: () => [undefined, () => {}] }
    const client = definition.factory(() => react)
    const snapshot = {
      value: { customProviders: { demo: { baseUrl: 'https://demo.example/v1', apiKey: 'super-secret' } } },
      user: { customProviders: { demo: { baseUrl: 'https://demo.example/v1', apiKey: 'super-secret' } } },
    }
    const masked = client.customProvidersText(snapshot)
    assert.doesNotMatch(masked, /super-secret/)
    assert.match(masked, /__KEEP_SAVED_API_KEY__/)
    const drafts = client.emptyDrafts()
    drafts.customProviders = masked
    drafts.models = ''
    const saved = client.buildSaveOps(snapshot, drafts).ops.find((x) => x.path.join('.') === 'customProviders')
    assert.equal(saved.value.demo.apiKey, 'super-secret')
  })

  await test('网页密钥留空不产生 unset，已存 key 不会被空草稿删掉', async () => {
    const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
    let definition
    runInNewContext(source, { window: { __ModuleLoader__: { load: (value) => { definition = value } } } })
    const react = { createElement: () => null, useEffect: () => {}, useRef: () => ({ current: undefined }), useState: () => [undefined, () => {}] }
    const client = definition.factory(() => react)
    const snapshot = {
      value: { apiKeys: { qwen: 'sk-saved' }, baseUrls: { qwen: 'https://qwen.example' } },
      user: { apiKeys: { qwen: 'sk-saved' }, baseUrls: { qwen: 'https://qwen.example' } },
    }
    const drafts = client.emptyDrafts()
    drafts.models = ''
    const ops = client.buildSaveOps(snapshot, drafts).ops
    assert.equal(ops.some((o) => o.path.join('.') === 'apiKeys.qwen' && o.op === 'unset'), false)
    assert.equal(ops.some((o) => o.path.join('.') === 'baseUrls.qwen' && o.op === 'unset'), true)
  })

  await test('no_logo、旧折叠分组和重复模型动作已清理', async () => {
    const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
    const pickerSource = await readFile(new URL('../lib/picker.mjs', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /no_logo|stripWatermark|softenPrompt/)
    assert.doesNotMatch(pickerSource, /buildGroups|registerOnePick|失败自动切下一个/)
  })

  console.log(`\n${tests.length} 项离线回归全部通过。`)
} finally {
  await new Promise((resolvePromise) => server.close(resolvePromise))
  const cleaned = resolve(root)
  // 清理守卫与 mkdtemp 的落点同步：只删 tmpdir 下以 .imagegen-smoke- 开头的目录。
  if (cleaned.startsWith(resolve(tmpdir())) && basename(cleaned).startsWith('.imagegen-smoke-')) await rm(cleaned, { recursive: true, force: true })
}
