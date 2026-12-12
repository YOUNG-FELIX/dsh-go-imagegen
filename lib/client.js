// imagegen 设置客户端。当前仓库直接维护这份浏览器包，不再依赖缺失的生成脚本。
window.__ModuleLoader__.load({
	id: "dsh-go-imagegen",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		;(() => {
		const dep_h = require("react").createElement;
		const dep_useEffect = require("react").useEffect;
		const dep_useRef = require("react").useRef;
		const dep_useState = require("react").useState;
		// —— client/imagegen-card-core.js ——
		const m0_IMAGEGEN_NS = 'imagegen'
		
		const m0_IMAGEGEN_FIELDS = [
		  { path: 'apiKeys.doubao', kind: 'secret' },
		  { path: 'apiKeys.qwen', kind: 'secret' },
		  { path: 'baseUrls.doubao', kind: 'url' },
		  { path: 'baseUrls.qwen', kind: 'url' },
		]
		
		const m0_BUILTIN_ENDPOINTS = {
		  doubao: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
		  qwen: 'https://maas.qianwenaiapi.com/compatible-mode/v1/images/generations',
		}
		
		const m0_BUILTIN_MODELS = {
		  doubao: 'doubao-seedream-5-0-pro-260628',
		  // 与运行时口径统一：qwen 通道默认 wan2.7-image-pro（通义万相）。
		  // qwen-image-3.0-pro 需单独开通，未开通账号用它会直接报错。
		  qwen: 'wan2.7-image-pro',
		}
		
		const m0_BUILTIN_KEY_ENV = {
		  doubao: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
		  qwen: ['DASHSCOPE_API_KEY', 'ALIYUN_API_KEY'],
		}
		
		const m0_BUILTIN_CHANNELS = ['doubao', 'qwen']
		
		const m0_MODEL_ID_SUFFIX = 'model'
		const m0_MODEL_LABEL_SUFFIX = 'label'
		
		function m0_emptyDrafts() {
		  return {
		    'apiKeys.doubao': '',
		    'apiKeys.qwen': '',
		    'baseUrls.doubao': '',
		    'baseUrls.qwen': '',
		    'models.doubao': '',
		    'models.qwen': '',
		    customProviders: '',
		  }
		}
		
		function m0_pathValue(root, path) {
		  let node = root
		  for (const key of path.split('.')) {
		    if (typeof node !== 'object' || node === null) return undefined
		    node = node[key]
		  }
		  return node
		}
		
		function m0_draftFromSnapshot(snapshot, path) {
		  const value = m0_pathValue(snapshot.value, path)
		  return typeof value === 'string' ? value : ''
		}
		
		function m0_isOverridden(snapshot, path) {
		  return m0_pathValue(snapshot.user, path) !== undefined
		}
		
		function m0_isConfigured(snapshot, path) {
		  return m0_hasNonEmpty(snapshot.base, path) || m0_hasNonEmpty(snapshot.user, path) || m0_hasNonEmpty(snapshot.value, path)
		}
		
		function m0_hasNonEmpty(root, path) {
		  const value = m0_pathValue(root, path)
		  return typeof value === 'string' && value.trim() !== ''
		}
		
		function m0_envFallbackNames(channel) {
		  return m0_BUILTIN_KEY_ENV[channel] ?? []
		}
		
		function m0_modelOf(models, channel) {
		  return m0_readModelEntry(models, m0_modelPath(channel))
		    ?? m0_readModelEntry(models, `${channel}/default`)
		    ?? m0_readModelEntry(models, m0_legacyModelPath(channel))
		}
		
		function m0_readModelEntry(models, key) {
		  if (typeof models !== 'object' || models === null || Array.isArray(models)) return undefined
		  const value = models[key]
		  if (typeof value === 'string') {
		    const id = value.trim()
		    return id === '' ? undefined : { id }
		  }
		  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		    const id = typeof value.id === 'string' ? value.id.trim() : ''
		    if (id === '') return undefined
		    const label = typeof value.label === 'string' && value.label.trim() !== '' ? value.label.trim() : undefined
		    return label === undefined ? { id } : { id, label }
		  }
		  return undefined
		}
		
		function m0_modelAliasRows(models) {
		  if (typeof models !== 'object' || models === null || Array.isArray(models)) return []
		  const rows = []
		  for (const [key, value] of Object.entries(models)) {
		    const [channel, ...rest] = String(key).split('/')
		    const alias = rest.join('/')
		    if (channel === '' || alias === '' || alias === 'default') continue
		    if (alias === m0_MODEL_ID_SUFFIX || alias === m0_MODEL_LABEL_SUFFIX) continue
		    const spec = m0_readModelEntry({ [key]: value }, key)
		    if (spec === undefined) continue
		    rows.push({ channel, alias, ...spec })
		  }
		  return rows
		}
		
		function m0_customProvidersText(snapshot) {
		  const value = m0_pathValue(snapshot.value, 'customProviders')
		  if (typeof value !== 'object' || value === null || Array.isArray(value)) return ''
		  if (Object.keys(value).length === 0) return ''
		  const masked = Object.fromEntries(Object.entries(value).map(([key, spec]) => {
		    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return [key, spec]
		    const row = { ...spec }
		    if (typeof row.apiKey === 'string' && row.apiKey !== '') row.apiKey = '__KEEP_SAVED_API_KEY__'
		    return [key, row]
		  }))
		  return JSON.stringify(masked, null, 2)
		}
		
		function m0_customChannelNames(snapshot) {
		  const value = m0_pathValue(snapshot.value, 'customProviders')
		  if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
		  return Object.keys(value)
		}
		
		function m0_customProvidersProblem(raw) {
		  if (raw.trim() === '') return false
		  try {
		    const parsed = JSON.parse(raw)
		    return typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
		  } catch {
		    return true
		  }
		}
		
		function m0_modelsProblem(raw) {
		  if (raw.trim() === '') return false
		  try {
		    const parsed = JSON.parse(raw)
		    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return true
		    return Object.values(parsed).some((value) => typeof value !== 'string'
		      && (typeof value !== 'object' || value === null || Array.isArray(value)))
		  } catch {
		    return true
		  }
		}
		
		function m0_segments(path) {
		  return path.split('.')
		}
		
		function m0_modelPath(channel) {
		  return channel
		}
		
		function m0_legacyModelPath(channel) {
		  return `${channel}/${m0_MODEL_ID_SUFFIX}`
		}
		
		function m0_modelOverridePresent(snapshot, channel) {
		  const user = snapshot.user
		  if (typeof user !== 'object' || user === null) return false
		  const models = user.models
		  if (typeof models !== 'object' || models === null || Array.isArray(models)) return false
		  return models[m0_modelPath(channel)] !== undefined
		    || models[`${channel}/default`] !== undefined
		    || models[m0_legacyModelPath(channel)] !== undefined
		}
		
		function m0_buildSaveOps(snapshot, drafts) {
		  if (m0_customProvidersProblem(drafts.customProviders)) {
		    return { ops: [], error: 'customProviders 必须是 JSON 对象' }
		  }
		  if (m0_modelsProblem(drafts.models)) {
		    return { ops: [], error: 'models 必须是 JSON 对象，且每个值是字符串或 { id, label } 对象' }
		  }
		
		  const ops = []
		  for (const field of m0_IMAGEGEN_FIELDS) {
		    const draft = drafts[field.path].trim()
		    if (draft !== '') { ops.push({ op: 'set', path: m0_segments(field.path), value: draft }); continue }
		    // 密钥只写不读：留空只表示「这次不改」，绝不能转成 unset 把已存的 key 删掉。
		    if (field.kind === 'secret') continue
		    if (m0_isOverridden(snapshot, field.path)) ops.push({ op: 'unset', path: m0_segments(field.path) })
		  }
		
		  for (const channel of m0_modelRowChannels(snapshot, drafts)) {
		
		    const draft = (drafts[`models.${channel}`] ?? '').trim()
		
		    if (draft !== '') {
		      ops.push({ op: 'set', path: ['models', m0_modelPath(channel)], value: draft })
		
		      if (m0_legacyOverridePresent(snapshot, channel)) {
		        ops.push({ op: 'unset', path: ['models', m0_legacyModelPath(channel)] })
		        ops.push({ op: 'unset', path: ['models', `${channel}/${m0_MODEL_LABEL_SUFFIX}`] })
		      }
		    } else if (m0_modelOverridePresent(snapshot, channel)) {
		
		      ops.push({ op: 'unset', path: ['models', m0_modelPath(channel)] })
		      ops.push({ op: 'unset', path: ['models', m0_legacyModelPath(channel)] })
		      ops.push({ op: 'unset', path: ['models', `${channel}/${m0_MODEL_LABEL_SUFFIX}`] })
		    }
		  }
		
		  const rawCustom = drafts.customProviders.trim()
		  if (rawCustom !== '') {
		    const parsed = JSON.parse(rawCustom)
		    const previous = m0_pathValue(snapshot.value, 'customProviders')
		    for (const [key, spec] of Object.entries(parsed)) {
		      if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) continue
		      const saved = previous?.[key]?.apiKey
		      if (spec.apiKey === '__KEEP_SAVED_API_KEY__' || (spec.apiKey === undefined && typeof saved === 'string' && saved !== '')) {
		        if (typeof saved === 'string' && saved !== '') spec.apiKey = saved
		        else delete spec.apiKey
		      }
		    }
		    ops.push({ op: 'set', path: ['customProviders'], value: parsed })
		  } else if (m0_isOverridden(snapshot, 'customProviders')) {
		    ops.push({ op: 'unset', path: ['customProviders'] })
		  }
		
		  const rawModels = drafts.models.trim()
		  if (rawModels !== '') {
		
		    ops.push({ op: 'set', path: ['models'], value: JSON.parse(rawModels) })
		  }
		
		  return { ops }
		}
		
		function m0_modelRowChannels(snapshot, drafts) {
		  const channels = [...m0_BUILTIN_CHANNELS]
		  for (const channel of m0_customChannelNamesFrom(snapshot, drafts)) {
		    if (!channels.includes(channel)) channels.push(channel)
		  }
		  return channels
		}
		
		function m0_customChannelNamesFrom(snapshot, drafts) {
		  const raw = typeof drafts.customProviders === 'string' ? drafts.customProviders.trim() : ''
		  if (raw !== '') {
		    try {
		      const parsed = JSON.parse(raw)
		      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return Object.keys(parsed)
		    } catch {
		
		    }
		  }
		  return m0_customChannelNames(snapshot)
		}
		
		function m0_legacyOverridePresent(snapshot, channel) {
		  const user = snapshot.user
		  if (typeof user !== 'object' || user === null) return false
		  const models = user.models
		  if (typeof models !== 'object' || models === null || Array.isArray(models)) return false
		  return models[m0_legacyModelPath(channel)] !== undefined
		}
		// —— client/ImagegenCard.js ——
		const __ns_0 = { IMAGEGEN_NS: m0_IMAGEGEN_NS, IMAGEGEN_FIELDS: m0_IMAGEGEN_FIELDS, BUILTIN_ENDPOINTS: m0_BUILTIN_ENDPOINTS, BUILTIN_MODELS: m0_BUILTIN_MODELS, BUILTIN_KEY_ENV: m0_BUILTIN_KEY_ENV, BUILTIN_CHANNELS: m0_BUILTIN_CHANNELS, MODEL_ID_SUFFIX: m0_MODEL_ID_SUFFIX, MODEL_LABEL_SUFFIX: m0_MODEL_LABEL_SUFFIX, emptyDrafts: m0_emptyDrafts, draftFromSnapshot: m0_draftFromSnapshot, isOverridden: m0_isOverridden, isConfigured: m0_isConfigured, envFallbackNames: m0_envFallbackNames, modelOf: m0_modelOf, modelAliasRows: m0_modelAliasRows, customProvidersText: m0_customProvidersText, customChannelNames: m0_customChannelNames, customProvidersProblem: m0_customProvidersProblem, modelsProblem: m0_modelsProblem, modelOverridePresent: m0_modelOverridePresent, buildSaveOps: m0_buildSaveOps };
		
		const m1_cardStyles = {
		  card: {
		    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))',
		    borderRadius: 12,
		    padding: '16px 20px',
		    display: 'flex',
		    flexDirection: 'column',
		    gap: 14,
		    background: 'var(--dsw-alias-bg-module-plain, transparent)',
		  },
		  // 合并设置页里卡片本体不再自带外框：section 外框由 m5_SettingsApp 统一
		  // 提供，本体只负责纵向排布（通道与密钥 + 模型设置两个分区）。
		  body: { display: 'flex', flexDirection: 'column', gap: 14 },
		  head: { display: 'flex', flexDirection: 'column', gap: 4 },
		  title: { color: 'var(--dsw-alias-label-primary, inherit)', fontSize: 15, fontWeight: 600, margin: 0 },
		  description: { color: 'var(--dsw-alias-label-tertiary, #888)', fontSize: 12.5, margin: 0 },
		  group: { display: 'flex', flexDirection: 'column', gap: 12 },
		  groupTitle: { color: 'var(--dsw-alias-label-secondary, inherit)', fontSize: 13, fontWeight: 600, margin: 0 },
		  field: { display: 'flex', flexDirection: 'column', gap: 4 },
		  fieldHead: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
		  label: { color: 'var(--dsw-alias-label-secondary, inherit)', fontSize: 13, fontWeight: 500 },
		  badge: {
		    fontSize: 11,
		    padding: '1px 8px',
		    borderRadius: 999,
		    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))',
		    color: 'var(--dsw-alias-label-tertiary, #999)',
		  },
		  badgeOn: { background: 'var(--dsw-alias-bg-module-hover, rgba(128,128,128,.12))' },
		  input: {
		    boxSizing: 'border-box',
		    width: '100%',
		    font: 'inherit',
		    fontSize: 13,
		    padding: '7px 10px',
		    borderRadius: 8,
		    border: '0.5px solid var(--dsw-alias-border-input, rgba(128,128,128,.45))',
		    background: 'var(--dsw-alias-bg-input, transparent)',
		    color: 'var(--dsw-alias-label-primary, inherit)',
		  },
		  textarea: {
		    boxSizing: 'border-box',
		    width: '100%',
		    minHeight: 132,
		    resize: 'vertical',
		    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
		    fontSize: 12.5,
		    lineHeight: 1.5,
		    padding: '8px 10px',
		    borderRadius: 8,
		    border: '0.5px solid var(--dsw-alias-border-input, rgba(128,128,128,.45))',
		    background: 'var(--dsw-alias-bg-input, transparent)',
		    color: 'var(--dsw-alias-label-primary, inherit)',
		  },
		  hint: { color: 'var(--dsw-alias-label-tertiary, #888)', fontSize: 12, margin: 0 },
		  warn: { color: 'var(--dsw-alias-label-danger, #d03050)', fontSize: 12, margin: 0 },
		  actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' },
		  button: {
		    font: 'inherit',
		    fontSize: 13,
		    padding: '6px 14px',
		    borderRadius: 8,
		    cursor: 'pointer',
		    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.45))',
		    background: 'var(--dsw-alias-bg-module-hover, rgba(128,128,128,.1))',
		    color: 'var(--dsw-alias-label-primary, inherit)',
		  },
		  primary: {
		    border: '0',
		    background: 'var(--dsw-alias-interactive-bg-primary, #2456e6)',
		    color: '#fff',
		  },
		  status: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #888)' },
		  divider: { height: 1, background: 'var(--dsw-alias-border-l2, rgba(128,128,128,.2))', margin: '2px 0' },
		  // 分页标签：一页只放一类设置，避免整块设置长到需要一直滚。
		  paneBar: {
		    display: 'flex', gap: 6, flexWrap: 'wrap',
		    paddingBottom: 10, marginBottom: 2,
		    borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2))',
		  },
		  paneBtn: {
		    font: 'inherit', fontSize: 13, padding: '5px 12px', borderRadius: 999, cursor: 'pointer',
		    border: '0.5px solid transparent', background: 'transparent',
		    color: 'var(--dsw-alias-label-secondary, inherit)',
		  },
		  paneBtnOn: {
		    background: 'var(--dsw-alias-bg-module-hover, rgba(128,128,128,.14))',
		    color: 'var(--dsw-alias-label-primary, inherit)', fontWeight: 600,
		  },
		}
		
		const m1_FIELD_COPY = {
		  'apiKeys.doubao': { label: 'keyDoubao', hint: 'keyDoubaoHint' },
		  'apiKeys.qwen': { label: 'keyQwen', hint: 'keyQwenHint' },
		  'baseUrls.doubao': { label: 'urlDoubao', hint: 'urlDoubaoHint' },
		  'baseUrls.qwen': { label: 'urlQwen', hint: 'urlQwenHint' },
		}
		
		const m1_CUSTOM_FIELD_ID = 'imagegen-customProviders'
		
		const m1_MODELS_FIELD_ID = 'imagegen-models'
		
		function m1_ImagegenCard(props) {
		  const { t } = props
		
		  const snapshot = props.useImagegenCard((value) => value)
		
		  const [drafts, setDrafts] = dep_useState(__ns_0.emptyDrafts)
		  const [modelsDraft, setModelsDraft] = dep_useState('')
		  const [busy, setBusy] = dep_useState(false)
		  const [result, setResult] = dep_useState('')
		  const [errorText, setErrorText] = dep_useState('')
		  const seeded = dep_useRef(undefined)
		
		  const revision = snapshot.revision
		  dep_useEffect(() => {
		    if (snapshot.status !== 'ready' || revision === undefined) return
		    if (seeded.current === revision) return
		    seeded.current = revision
		    setDrafts(__ns_0.emptyDrafts())
		    setModelsDraft('')
		    setResult('')
		    setErrorText('')
		
		  }, [snapshot.status, revision])
		
		  if (snapshot.status === 'loading') {
		    return dep_h('div', { style: m1_cardStyles.head },
		      dep_h('h3', { style: m1_cardStyles.title }, t('title')),
		      dep_h('p', { style: m1_cardStyles.hint }, t('loading')))
		  }
		
		  const editable = snapshot.status === 'ready' && snapshot.writable
		  const unavailable = snapshot.status === 'unavailable'
		  const currentModels = snapshot.value === undefined ? undefined : snapshot.value.models
		  const draftOf = (path) => drafts[path]
		  const setDraft = (path, text) => setDrafts((draft) => ({ ...draft, [path]: text }))
		
		  const stringField = (path) => {
		    const spec = __ns_0.IMAGEGEN_FIELDS.find((field) => field.path === path)
		    const copy = m1_FIELD_COPY[path]
		    const secret = spec.kind === 'secret'
		    const configured = secret && __ns_0.isConfigured(snapshot, path)
		    const overridden = __ns_0.isOverridden(snapshot, path)
		    const text = draftOf(path)
		
		    const resolved = __ns_0.draftFromSnapshot(snapshot, path)
		    // 密钥永不回显：输入框只显示本次新输入的内容，已存 key 只给状态徽标。
		    const shown = secret ? text : (text !== '' || resolved === '' ? text : resolved)
		    const badge = secret
		      ? dep_h('span', { style: { ...m1_cardStyles.badge, ...(configured ? m1_cardStyles.badgeOn : {}) } },
		        t(configured ? 'configured' : 'unconfigured'))
		      : (overridden ? dep_h('span', { style: { ...m1_cardStyles.badge, ...m1_cardStyles.badgeOn } }, 'override') : null)
		    return dep_h('div', { key: path, style: m1_cardStyles.field },
		      dep_h('div', { style: m1_cardStyles.fieldHead },
		        dep_h('label', { style: m1_cardStyles.label, htmlFor: `imagegen-${path}` }, t(copy.label)),
		        badge),
		      dep_h('input', {
		        id: `imagegen-${path}`,
		        style: m1_cardStyles.input,
		        type: secret ? 'password' : 'text',
		        autoComplete: secret ? 'off' : undefined,
		        spellCheck: false,
		        value: shown,
		        placeholder: secret ? t('keyPlaceholder') : (resolved || undefined),
		        disabled: !editable,
		        onChange: (event) => setDraft(path, event.target.value),
		      }),
		      dep_h('p', { style: m1_cardStyles.hint }, t(copy.hint)))
		  }
		
		  const draftCustomNames = () => {
		    const raw = (drafts.customProviders ?? '').trim()
		    if (raw !== '') {
		      try {
		        const parsed = JSON.parse(raw)
		        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return Object.keys(parsed)
		      } catch {
		
		      }
		    }
		    return __ns_0.customChannelNames(snapshot)
		  }
		
		  const customNames = draftCustomNames()
		
		  const modelField = (channel) => {
		    const configured = __ns_0.modelOf(currentModels, channel)
		    const text = draftOf(`models.${channel}`)
		    const fallback = __ns_0.BUILTIN_MODELS[channel]
		    const shown = text !== '' ? text : (configured?.id ?? '')
		    const isCustom = !__ns_0.BUILTIN_CHANNELS.includes(channel)
		    return dep_h('div', { key: `model-${channel}`, style: m1_cardStyles.field },
		      dep_h('div', { style: m1_cardStyles.fieldHead },
		        dep_h('label', { style: m1_cardStyles.label, htmlFor: `imagegen-model-${channel}` }, `${channel} ${t('modelLabel')}`),
		        isCustom ? dep_h('span', { style: m1_cardStyles.badge }, t('customBadge')) : null,
		        configured !== undefined
		          ? dep_h('span', { style: { ...m1_cardStyles.badge, ...m1_cardStyles.badgeOn } }, 'override')
		          : null),
		      dep_h('input', {
		        id: `imagegen-model-${channel}`,
		        style: m1_cardStyles.input,
		        type: 'text',
		        spellCheck: false,
		        value: shown,
		        placeholder: fallback ?? t('modelPlaceholder'),
		        disabled: !editable,
		        onChange: (event) => setDraft(`models.${channel}`, event.target.value),
		      }),
		      dep_h('p', { style: m1_cardStyles.hint },
		        `${t('modelHint')}${fallback === undefined ? '' : ` ${t('modelDefaultHint')}${fallback}`}`))
		  }
		
		  const aliases = __ns_0.modelAliasRows(currentModels)
		
		  const onSave = async () => {
		    const built = __ns_0.buildSaveOps(snapshot, { ...drafts, models: modelsDraft })
		    if (built.error !== undefined) {
		      setResult('error')
		      setErrorText(t(built.error === 'customProviders 必须是 JSON 对象' ? 'customInvalid' : 'modelsJsonInvalid'))
		      return
		    }
		    if (built.ops.length === 0) {
		      setResult('ok')
		      return
		    }
		    setBusy(true)
		    setResult('')
		    setErrorText('')
		    try {
		      const accepted = await props.save(built.ops)
		      if (accepted === false) throw new Error(t('conflict'))
		      setResult('ok')
		      setDrafts(__ns_0.emptyDrafts())
		      setModelsDraft('')
		    } catch (error) {
		      setResult('error')
		      setErrorText(error instanceof Error ? error.message : String(error))
		    } finally {
		      setBusy(false)
		    }
		  }
		
		  const onDiscard = () => {
		    props.discard()
		    seeded.current = undefined
		    setDrafts(__ns_0.emptyDrafts())
		    setModelsDraft('')
		    setResult('')
		    setErrorText('')
		  }
		
		  const customBad = __ns_0.customProvidersProblem(drafts.customProviders)
		  // models 草稿必须用 modelsProblem 校验（值须为字符串或 {id,label}）；
		  // 旧实现误用了 customProvidersProblem，结构非法的 models 也会放行。
		  const modelsBad = __ns_0.modelsProblem(modelsDraft)
		  const customCurrent = __ns_0.customProvidersText(snapshot)
		  const customShown = drafts.customProviders !== '' ? drafts.customProviders : customCurrent
		  // 网页设置页按「模型 / 密钥 / 高级 JSON」分页渲染，一次只放一类设置，
		  // 不再把全部内容堆成一长条（pane 省略 = 'all'，保留旧的一整页布局）。
		  const pane = props.pane ?? 'all'
		  const showModels = pane === 'all' || pane === 'models'
		  const showKeys = pane === 'all' || pane === 'keys'
		  const showJson = pane === 'all' || pane === 'json'
		
		  return dep_h('div', { style: m1_cardStyles.body },
		    dep_h('header', { style: m1_cardStyles.head },
		      dep_h('h3', { style: m1_cardStyles.title }, t('title')),
		      dep_h('p', { style: m1_cardStyles.description }, t('description'))),
		
		    unavailable ? dep_h('p', { style: m1_cardStyles.warn }, t('unavailable')) : null,
		
		    showModels
		      ? dep_h('div', { style: m1_cardStyles.group },
		        dep_h('h4', { style: m1_cardStyles.groupTitle }, t('modelsTitle')),
		        dep_h('p', { style: m1_cardStyles.hint }, t('modelsDescription')),
		        __ns_0.BUILTIN_CHANNELS.map((channel) => modelField(channel)),
		        customNames.map((channel) => modelField(channel)),
		        aliases.length > 0
		          ? dep_h('p', { style: m1_cardStyles.hint },
		            `${t('aliasesLabel')}${aliases.map((row) => `${row.channel}/${row.alias} → ${row.id}`).join('；')}`)
		          : null)
		      : null,
		
		    showModels && (showKeys || showJson) ? dep_h('div', { style: m1_cardStyles.divider }) : null,
		
		    showKeys
		      ? dep_h('div', { style: m1_cardStyles.group },
		        dep_h('h4', { style: m1_cardStyles.groupTitle }, t('builtinTitle')),
		        __ns_0.IMAGEGEN_FIELDS.map((field) => stringField(field.path)))
		      : null,
		
		    showKeys && showJson ? dep_h('div', { style: m1_cardStyles.divider }) : null,
		
		    showJson ? dep_h('div', { style: m1_cardStyles.group },
		      dep_h('h4', { style: m1_cardStyles.groupTitle }, t('customTitle')),
		      dep_h('textarea', {
		        id: m1_CUSTOM_FIELD_ID,
		        style: m1_cardStyles.textarea,
		        spellCheck: false,
		        value: customShown,
		        placeholder: t('customPlaceholder'),
		        disabled: !editable,
		        onChange: (event) => setDraft('customProviders', event.target.value),
		      }),
		      customBad
		        ? dep_h('p', { style: m1_cardStyles.warn }, t('customInvalid'))
		        : dep_h('div', { style: m1_cardStyles.fieldHead },
		          __ns_0.isOverridden(snapshot, 'customProviders')
		            ? dep_h('span', { style: { ...m1_cardStyles.badge, ...m1_cardStyles.badgeOn } }, 'override')
		            : null,
		          dep_h('p', { style: m1_cardStyles.hint }, t('customHint'))),
		      dep_h('p', { style: m1_cardStyles.hint },
		        `${t('envHint')}${__ns_0.BUILTIN_CHANNELS.map((channel) => `${channel}: ${__ns_0.BUILTIN_KEY_ENV[channel][0]}`).join('；')}`))
		      : null,
		
		    showJson ? dep_h('div', { style: m1_cardStyles.group },
		      dep_h('h4', { style: m1_cardStyles.groupTitle }, t('modelsJsonTitle')),
		      dep_h('textarea', {
		        id: m1_MODELS_FIELD_ID,
		        style: { ...m1_cardStyles.textarea, minHeight: 96 },
		        spellCheck: false,
		        value: modelsDraft,
		        placeholder: t('modelsJsonPlaceholder'),
		        disabled: !editable,
		        onChange: (event) => setModelsDraft(event.target.value),
		      }),
		      modelsBad
		        ? dep_h('p', { style: m1_cardStyles.warn }, t('modelsJsonInvalid'))
		        : dep_h('p', { style: m1_cardStyles.hint }, t('modelsJsonHint')))
		      : null,
		
		    dep_h('div', { style: m1_cardStyles.actions },
		      result === 'ok' ? dep_h('span', { style: m1_cardStyles.status }, t('saved')) : null,
		      result === 'error' ? dep_h('span', { style: { ...m1_cardStyles.status, ...m1_cardStyles.warn } }, t('error') + errorText) : null,
		      dep_h('button', { type: 'button', style: m1_cardStyles.button, disabled: !editable || busy, onClick: onDiscard }, t('discard')),
		      dep_h('button', {
		        type: 'button',
		        style: { ...m1_cardStyles.button, ...m1_cardStyles.primary },
		        disabled: !editable || busy,
		        onClick: onSave,
		      }, busy ? t('saving') : t('save'))))
		}
		
		const m1_CARD_COPY_KEYS = [
		  'title', 'description', 'loading', 'unavailable', 'modelsTitle', 'modelsDescription',
		  'modelLabel', 'modelHint', 'modelDefaultHint', 'modelPlaceholder', 'customBadge', 'aliasesLabel',
		  'builtinTitle', 'customTitle', 'customHint', 'customPlaceholder', 'customInvalid', 'envHint',
		  'modelsJsonTitle', 'modelsJsonHint', 'modelsJsonPlaceholder', 'modelsJsonInvalid',
		  'keyDoubao', 'keyDoubaoHint', 'keyQwen', 'keyQwenHint',
		  'urlDoubao', 'urlDoubaoHint', 'urlQwen', 'urlQwenHint',
		  'save', 'discard', 'saving', 'saved', 'error', 'conflict',
		  'configured', 'unconfigured', 'keyPlaceholder',
		  'vTitle', 'vHint', 'vEditTitle', 'vAddTitle', 'vPreset', 'vPresetNone',
		  'vKey', 'vName', 'vBaseUrl', 'vBaseUrlPh', 'vEndpoint', 'vEndpointPh',
		  'vModelsUrl', 'vModelsUrlPh', 'vModel', 'vModelWord', 'vKind', 'vSizeSep',
		  'vSizeSepAli', 'vFree', 'vApiKey', 'vKeySavedPh', 'vKeyEnvPh', 'vKeyEnv',
		  'vKeyEnvPhEx', 'vSaveToList', 'vTest', 'vTesting', 'vDeepTest', 'vCancel',
		  'vEditorHint', 'vDisabledBadge', 'vFreeBadge', 'vHasKey', 'vNoKey',
		  'vEnable', 'vDisable', 'vEditBtn', 'vDelete', 'vAddNew', 'vRefresh',
		  'vRestore', 'vTestOk', 'vTestFail', 'vLoadFail', 'vSavedMsg',
		  'vConflictMsg', 'vSaveFail', 'vUnknown',
		]
		// —— client/imagegen-toolview.js ——
		function m2_parseResult(content) {
		  const text = []
		  const images = []
		  if (!Array.isArray(content)) return { text: '', images }
		  for (const block of content) {
		    if (block === null || typeof block !== 'object') continue
		    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
		      text.push(block.text)
		    } else if (block.type === 'image' && block.attachment !== undefined && block.attachment !== null) {
		      images.push(block.attachment)
		    }
		  }
		  return { text: text.join('\n'), images }
		}
		
		const m2_viewStyles = {
		  card: {
		    border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))',
		    borderRadius: 12,
		    padding: '12px 16px',
		    display: 'flex',
		    flexDirection: 'column',
		    gap: 10,
		    background: 'var(--dsw-alias-bg-module-plain, transparent)',
		    fontFamily: 'inherit',
		  },
		  head: { display: 'flex', flexDirection: 'column', gap: 4 },
		  title: { margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--dsw-alias-label-primary, inherit)' },
		  meta: { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #888)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
		  gallery: { display: 'flex', flexWrap: 'wrap', gap: 10 },
		  img: { maxWidth: 300, maxHeight: 400, borderRadius: 8, objectFit: 'contain', border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))' },
		  placeholder: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #888)', margin: 0 },
		  error: { color: 'var(--dsw-alias-label-danger, #d03050)' },
		}
		
		function m2_GalleryImage(props) {
		  const imageRef = props.imageRef
		  const loader = props.loader
		  const initial = typeof loader.peek === 'function' ? loader.peek(imageRef) : undefined
		  const [url, setUrl] = dep_useState(initial)
		  const [failed, setFailed] = dep_useState(false)
		
		  dep_useEffect(() => {
		    if (url !== undefined) return undefined
		    let stale = false
		    Promise.resolve(loader(imageRef)).then(
		      (next) => { if (!stale) setUrl(next) },
		      () => { if (!stale) setFailed(true) },
		    )
		    return () => { stale = true }
		
		  }, [imageRef.attachmentId])
		
		  if (failed) return dep_h('p', { style: m2_viewStyles.placeholder }, '图片加载失败（附件可能已过期）')
		  if (url === undefined) return dep_h('p', { style: m2_viewStyles.placeholder }, '图片加载中…')
		  return dep_h('img', {
		    src: url,
		    alt: imageRef.name ?? `generated ${imageRef.width ?? ''}x${imageRef.height ?? ''}`,
		    style: m2_viewStyles.img,
		  })
		}
		
		function m2_GenerateImageToolview(props) {
		  const block = props.block
		
		  const settled = block?.kind === 'tool-result' ? block : undefined
		
		  if (settled === undefined) {
		    return dep_h('section', { style: m2_viewStyles.card },
		      dep_h('h4', { style: m2_viewStyles.title }, `🎨 ${props.toolName ?? 'generate_image'} · 生成中…`))
		  }
		
		  const loader = props.loadImage
		  const parsed = m2_parseResult(settled.content)
		  const failed = settled.isError === true
		
		  return dep_h('section', { style: m2_viewStyles.card },
		    dep_h('header', { style: m2_viewStyles.head },
		      dep_h('h4', { style: { ...m2_viewStyles.title, ...(failed ? m2_viewStyles.error : {}) } },
		        failed ? '🎨 generate_image 失败' : '🎨 生图完成'),
		      failed && settled.error !== undefined
		        ? dep_h('p', { style: m2_viewStyles.meta },
		          (settled.error.name ?? 'tool-error') + (settled.error.code === undefined ? '' : ` (${settled.error.code})`))
		        : null),
		    parsed.images.length > 0 && loader !== undefined
		      ? dep_h('div', { style: m2_viewStyles.gallery },
		        parsed.images.map((imageRef) => dep_h(m2_GalleryImage, {
		          key: imageRef.attachmentId,
		          imageRef: imageRef,
		          loader: loader,
		        })))
		      : null,
		    parsed.text !== '' ? dep_h('p', { style: m2_viewStyles.meta }, parsed.text) : null,
		    parsed.images.length === 0 && parsed.text === ''
		      ? dep_h('p', { style: m2_viewStyles.placeholder }, '（无结果内容）')
		      : null)
		}
		// —— client/locales.js ——
		const m3_zh = {
		  title: 'imagegen',
		  description: '内置豆包 Seedream 与通义万相（qwen）；每个通道用哪个模型由你自由填写，本地部署或中转站模型写进下面的“自定义通道”，保存后对下一次生图调用即时生效。',
		  loading: '正在读取配置…',
		  unavailable: '当前 profile 没有可写的 imagegen 配置节（entry id 不是 imagegen？）。请把它装成 id = imagegen 的 bundle，或用 cordis.patch.yml 直接配置。',
		
		  modelsTitle: '模型',
		  modelsDescription: '每个通道使用哪个模型：直接填模型 id 即可（内置通道填空前，用的是各家的默认快照 id）。',
		  modelLabel: '模型 id',
		  modelHint: '可自由填写任意模型 id；留空并保存 = 清除覆盖、回到默认。',
		  modelDefaultHint: '内置默认：',
		  modelPlaceholder: '模型 id',
		  customBadge: '自定义',
		  aliasesLabel: '已声明别名：',
		
		  builtinTitle: '内置通道',
		  customTitle: '自定义通道（customProviders）',
		  customHint: '一个 JSON 对象：{ "名字": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "…", "apiKeyOptional": true } }。baseUrl 可写裸主机或完整 /images/generations 地址；本地免鉴权端点加 apiKeyOptional:true。',
		  customPlaceholder: '{\n  "local": {\n    "baseUrl": "http://127.0.0.1:11434/v1",\n    "model": "flux",\n    "apiKeyOptional": true,\n    "sendWatermark": false,\n    "size": "1024x1024"\n  }\n}',
		  customInvalid: '自定义通道不是合法 JSON 对象，未保存该字段。',
		  envHint: '也可用环境变量兜底：',
		
		  modelsJsonTitle: '模型明细（models，可选）',
		  modelsJsonHint: '高级写法：整块覆盖 models。键可以是 "doubao"（该通道默认模型），也可以是 "relay/gpt-image"（别名，工具入参 model 可用别名）。值是模型 id 字符串，或 { "id": "…", "label": "…" }。',
		  modelsJsonPlaceholder: '{\n  "doubao": "doubao-seedream-5-0-pro-260628",\n  "relay/gpt-image": { "id": "gpt-image-1", "label": "中转站 GPT-Image" }\n}',
		  modelsJsonInvalid: 'models 不是合法 JSON 对象（每个值应为字符串或 { id, label } 对象）。',
		
		  keyDoubao: '豆包 API Key',
		  keyDoubaoHint: '火山方舟控制台创建；留空并保存 = 不改动已存 key。也可用环境变量 ARK_API_KEY。',
		  keyQwen: 'qwen API Key（阿里百炼）',
		  keyQwenHint: '百炼/DashScope 控制台创建；留空并保存 = 不改动已存 key。也可用环境变量 DASHSCOPE_API_KEY。',
		  urlDoubao: '豆包 API 地址',
		  urlDoubaoHint: '默认 https://ark.cn-beijing.volces.com/api/v3/images/generations',
		  urlQwen: 'qwen API 地址',
		  urlQwenHint: '默认 https://maas.qianwenaiapi.com/compatible-mode/v1/images/generations',
		
		  paneModels: '模型',
		  paneKeys: '通道密钥',
		  paneJson: '自定义 / JSON',
		  paneVendors: '供应商',

		  save: '保存',
		  discard: '放弃修改',
		  saving: '保存中…',
		  saved: '已保存',
		  error: '保存失败：',
		  conflict: '配置已被其它地方改动，请重读后再保存。',
		  configured: '已配置',
		  unconfigured: '未配置',
		  keyPlaceholder: 'sk-…（留空保持不变）',

		  // 供应商与优先顺序分区（与上方卡片共用同一份词典，不再单独硬编码）。
		  vTitle: '供应商与优先顺序',
		  vSummary: '共 {n} 家供应商，其中 {p} 家来自宿主池',
		  vPoolHint: '宿主池供应商直接读 dsh 的 llm-pi-ai 配置，自动同步，不用手动添加；这里只能启停和排序。',
		  vPoolBadge: '宿主池',
		  vModelCount: '模型 {n} 个',
		  vHint: '列表从上到下 = 自动优先顺序。每条「测试」真验域名 + /models 鉴权（能抓出填错的 url 和无效的体验凭证 key），点 ↑↓ 排序，保存后立刻生效。',
		  vEditTitle: '编辑供应商',
		  vAddTitle: '添加供应商',
		  vPreset: '选择预设',
		  vPresetNone: '— 从预设载入 / 或自定义 —',
		  vKey: '标识 key',
		  vName: '显示名称',
		  vBaseUrl: 'baseUrl',
		  vBaseUrlPh: 'https://host（只填域名）',
		  vEndpoint: 'endpoint',
		  vEndpointPh: '/api/v1/... 或完整URL',
		  vModelsUrl: 'modelsUrl',
		  vModelsUrlPh: '/compatible-mode/v1/models（验key用，可空）',
		  vModel: '默认模型',
		  vModelWord: '模型',
		  vKind: '类型 kind',
		  vSizeSep: '尺寸分隔',
		  vSizeSepAli: '* 阿里系',
		  vFree: '免key',
		  vApiKey: 'API key',
		  vKeySavedPh: '已保存（留空=不改）',
		  vKeyEnvPh: '留空用 keyEnv',
		  vKeyEnv: 'keyEnv',
		  vKeyEnvPhEx: 'DASHSCOPE_API_KEY 等',
		  vSaveToList: '保存进列表',
		  vTest: '测试',
		  vTesting: '测试中…',
		  vDeepTest: '深度测试',
		  vCancel: '取消',
		  vEditorHint: '先点「测试」真验 url + key，再保存；保存后顺序即优先顺序。',
		  vDisabledBadge: '停用',
		  vFreeBadge: '免费',
		  vHasKey: '有key',
		  vNoKey: '缺key',
		  vEnable: '启用',
		  vDisable: '停用',
		  vEditBtn: '编辑',
		  vDelete: '删',
		  vAddNew: '+ 添加（预设或自定义）',
		  vRefresh: '刷新',
		  vRestore: '恢复默认',
		  vTestOk: '✓ 测试通过',
		  vTestFail: '✗ 测试未通过',
		  vLoadFail: '读取失败：',
		  vSavedMsg: '已保存，优先顺序立即生效（无需重启）',
		  vConflictMsg: '配置已被别处修改，已重新载入；请再操作一次',
		  vSaveFail: '保存失败：',
		  vUnknown: '未知',
		}
		
		const m3_en = {
		  title: 'imagegen',
		  description: 'Built-in Doubao Seedream and Alibaba Wanxiang (qwen); the model of every channel is yours to fill in, and local deployments or gateway models go under "Custom providers" below. Changes apply to the next generation call.',
		  loading: 'Reading configuration…',
		  unavailable: 'This profile serves no writable imagegen configuration entry (is its entry id "imagegen"?). Install it as a bundle whose id is imagegen, or configure it in cordis.patch.yml.',
		
		  modelsTitle: 'Models',
		  modelsDescription: 'Which model each channel uses: type the model id directly (an empty built-in field keeps that vendor\u2019s default snapshot id).',
		  modelLabel: 'model id',
		  modelHint: 'Any model id is accepted; saving an empty field clears the override and restores the default.',
		  modelDefaultHint: 'Built-in default:',
		  modelPlaceholder: 'model id',
		  customBadge: 'custom',
		  aliasesLabel: 'Declared aliases: ',
		
		  builtinTitle: 'Built-in providers',
		  customTitle: 'Custom providers (customProviders)',
		  customHint: 'A JSON object: { "name": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "…", "apiKeyOptional": true } }. baseUrl may be a bare host or a full /images/generations URL; keyless local endpoints need apiKeyOptional:true.',
		  customPlaceholder: '{\n  "local": {\n    "baseUrl": "http://127.0.0.1:11434/v1",\n    "model": "flux",\n    "apiKeyOptional": true,\n    "sendWatermark": false,\n    "size": "1024x1024"\n  }\n}',
		  customInvalid: 'Custom providers is not a valid JSON object; that field was not saved.',
		  envHint: 'Environment fallbacks: ',
		
		  modelsJsonTitle: 'Model details (models, optional)',
		  modelsJsonHint: 'Advanced form: replaces the whole models map. A key is either "doubao" (that channel\u2019s default model) or "relay/gpt-image" (an alias the tool\u2019s model argument accepts). A value is a model id string or { "id": "…", "label": "…" }.',
		  modelsJsonPlaceholder: '{\n  "doubao": "doubao-seedream-5-0-pro-260628",\n  "relay/gpt-image": { "id": "gpt-image-1", "label": "Gateway GPT-Image" }\n}',
		  modelsJsonInvalid: 'models is not a valid JSON object (each value must be a string or an { id, label } object).',
		
		  keyDoubao: 'Doubao API key',
		  keyDoubaoHint: 'Create in the Volcengine Ark console; saving an empty field keeps the stored key. Env fallback: ARK_API_KEY.',
		  keyQwen: 'qwen API key (Alibaba Bailian)',
		  keyQwenHint: 'Create in the Bailian/DashScope console; saving an empty field keeps the stored key. Env fallback: DASHSCOPE_API_KEY.',
		  urlDoubao: 'Doubao API endpoint',
		  urlDoubaoHint: 'Default https://ark.cn-beijing.volces.com/api/v3/images/generations',
		  urlQwen: 'qwen API endpoint',
		  urlQwenHint: 'Default https://maas.qianwenaiapi.com/compatible-mode/v1/images/generations',
		
		  paneModels: 'Models',
		  paneKeys: 'Channel keys',
		  paneJson: 'Custom / JSON',
		  paneVendors: 'Providers',

		  save: 'Save',
		  discard: 'Discard',
		  saving: 'Saving…',
		  saved: 'Saved',
		  error: 'Save failed: ',
		  conflict: 'The configuration changed elsewhere; reload and save again.',
		  configured: 'Configured',
		  unconfigured: 'Not configured',
		  keyPlaceholder: 'sk-… (leave blank to keep)',

		  // Providers & priority zone (shares this dictionary with the card above).
		  vTitle: 'Providers & priority',
		  vSummary: '{n} providers, {p} from the host pool',
		  vPoolHint: 'Host-pool providers come straight from dsh\'s llm-pi-ai config and sync automatically; you can only enable/disable and reorder them here.',
		  vPoolBadge: 'Host pool',
		  vModelCount: '{n} models',
		  vHint: 'Top to bottom = automatic priority order. "Test" verifies the host + /models auth (catches wrong URLs and invalid trial keys); use ↑↓ to reorder; saving applies immediately.',
		  vEditTitle: 'Edit provider',
		  vAddTitle: 'Add provider',
		  vPreset: 'Preset',
		  vPresetNone: '— Load a preset / or custom —',
		  vKey: 'Key',
		  vName: 'Name',
		  vBaseUrl: 'baseUrl',
		  vBaseUrlPh: 'https://host (domain only)',
		  vEndpoint: 'endpoint',
		  vEndpointPh: '/api/v1/... or full URL',
		  vModelsUrl: 'modelsUrl',
		  vModelsUrlPh: '/compatible-mode/v1/models (key check, optional)',
		  vModel: 'Default model',
		  vModelWord: 'model',
		  vKind: 'Kind',
		  vSizeSep: 'Size separator',
		  vSizeSepAli: '* Alibaba',
		  vFree: 'No key needed',
		  vApiKey: 'API key',
		  vKeySavedPh: 'Saved (blank = keep)',
		  vKeyEnvPh: 'Blank = use keyEnv',
		  vKeyEnv: 'keyEnv',
		  vKeyEnvPhEx: 'e.g. DASHSCOPE_API_KEY',
		  vSaveToList: 'Save to list',
		  vTest: 'Test',
		  vTesting: 'Testing…',
		  vDeepTest: 'Deep test',
		  vCancel: 'Cancel',
		  vEditorHint: 'Test first to verify url + key, then save; list order is the priority order.',
		  vDisabledBadge: 'Disabled',
		  vFreeBadge: 'Free',
		  vHasKey: 'Key set',
		  vNoKey: 'No key',
		  vEnable: 'Enable',
		  vDisable: 'Disable',
		  vEditBtn: 'Edit',
		  vDelete: 'Del',
		  vAddNew: '+ Add (preset or custom)',
		  vRefresh: 'Refresh',
		  vRestore: 'Restore defaults',
		  vTestOk: '✓ Test passed',
		  vTestFail: '✗ Test failed',
		  vLoadFail: 'Load failed: ',
		  vSavedMsg: 'Saved; priority takes effect immediately (no restart).',
		  vConflictMsg: 'Changed elsewhere; reloaded — please retry.',
		  vSaveFail: 'Save failed: ',
		  vUnknown: 'unknown',
		}
		// —— client/index.js ——
		const __ns_1 = { ImagegenCard: m1_ImagegenCard, CARD_COPY_KEYS: m1_CARD_COPY_KEYS };
		const __ns_2 = { GenerateImageToolview: m2_GenerateImageToolview };
		const __ns_3 = { IMAGEGEN_NS: m0_IMAGEGEN_NS, IMAGEGEN_FIELDS: m0_IMAGEGEN_FIELDS, BUILTIN_ENDPOINTS: m0_BUILTIN_ENDPOINTS, BUILTIN_MODELS: m0_BUILTIN_MODELS, BUILTIN_KEY_ENV: m0_BUILTIN_KEY_ENV, BUILTIN_CHANNELS: m0_BUILTIN_CHANNELS, MODEL_ID_SUFFIX: m0_MODEL_ID_SUFFIX, MODEL_LABEL_SUFFIX: m0_MODEL_LABEL_SUFFIX, emptyDrafts: m0_emptyDrafts, draftFromSnapshot: m0_draftFromSnapshot, isOverridden: m0_isOverridden, isConfigured: m0_isConfigured, envFallbackNames: m0_envFallbackNames, modelOf: m0_modelOf, modelAliasRows: m0_modelAliasRows, customProvidersText: m0_customProvidersText, customChannelNames: m0_customChannelNames, customProvidersProblem: m0_customProvidersProblem, modelsProblem: m0_modelsProblem, modelOverridePresent: m0_modelOverridePresent, buildSaveOps: m0_buildSaveOps };
		const __ns_4 = { zh: m3_zh, en: m3_en };
		
		const m4_COPY_NS = 'settings.imagegen'
		
		const m4_dictionaries = { zh: __ns_4.zh, en: __ns_4.en }
		
		const m4_PLUGIN_INJECT = ['slots', 'locale', 'configForms']
		
		
		
		// 供应商管理区：预设与自定义供应商、可编辑字段、连通性测试、保存到列表，排序即优先顺序。
		// 样式与上方卡片共用同一套宿主设计变量（--dsw-alias-*），间距/圆角/按钮/徽标口径一致，
		// 不再自带一套 --border/--card/--accent 变量。
		const m4_VS = {
		  card: { padding: '12px 14px', marginBottom: 10, border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))', borderRadius: 10, background: 'var(--dsw-alias-bg-module-plain, transparent)' },
		  row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
		  label: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary, inherit)', minWidth: 76 },
		  input: { flex: 1, minWidth: 140, padding: '6px 9px', fontSize: 12.5, border: '0.5px solid var(--dsw-alias-border-input, rgba(128,128,128,.45))', borderRadius: 8, background: 'var(--dsw-alias-bg-input, transparent)', color: 'var(--dsw-alias-label-primary, inherit)' },
		  btn: { padding: '5px 12px', fontSize: 12.5, borderRadius: 8, border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.45))', background: 'var(--dsw-alias-bg-module-hover, rgba(128,128,128,.1))', color: 'var(--dsw-alias-label-primary, inherit)', cursor: 'pointer' },
		  btnPri: { padding: '6px 14px', fontSize: 12.5, borderRadius: 8, border: '0', background: 'var(--dsw-alias-interactive-bg-primary, #2456e6)', color: '#fff', cursor: 'pointer' },
		  badge: { fontSize: 11, padding: '1px 8px', borderRadius: 999, border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.35))', color: 'var(--dsw-alias-label-tertiary, #999)' },
		  good: { color: '#22a06b' }, bad: { color: 'var(--dsw-alias-label-danger, #e5484d)' }, warn: { color: '#d9a441' },
		  title: { fontSize: 13, fontWeight: 600, margin: '0 0 8px', color: 'var(--dsw-alias-label-secondary, inherit)' },
		  hint: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #888)', marginTop: 6, lineHeight: 1.5 },
		}
		const m4_vApi = async (path, body) => {
		  const r = await fetch(path, body
		    ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-imagegen-request': '1' }, body: JSON.stringify(body) }
		    : { method: 'GET' })
		  const data = await r.json().catch(() => ({}))
		  if (!r.ok && data.ok !== false) return { ok: false, error: data.error || `HTTP ${r.status}` }
		  return data
		}
		const m4_vClone = (o) => JSON.parse(JSON.stringify(o))
		function m4_VField(props) {
		  return dep_h('div', { style: { ...m4_VS.row, marginBottom: 6 } },
		    dep_h('span', { style: m4_VS.label }, props.label),
		    dep_h('input', { style: m4_VS.input, value: props.value ?? '', placeholder: props.placeholder, type: props.password ? 'password' : 'text',
		      onChange: (e) => props.onChange(e.target.value) }))
		}
		function m4_VEditor(props) {
		  const t = props.t
		  const d = props.draft, set = (k) => (v) => props.setDraft({ ...d, [k]: v })
		  const onPreset = (e) => {
		    const p = (props.presets || []).find((x) => x.key === e.target.value)
		    if (p) props.setDraft({ ...m4_vClone(p), id: 'preset-' + p.key + '-' + Date.now(), enabled: true, order: 999, apiKey: '' })
		  }
		  return dep_h('div', { style: m4_VS.card },
		    dep_h('div', { style: m4_VS.title }, d.id && !String(d.id).startsWith('new-') ? t('vEditTitle') : t('vAddTitle')),
		    dep_h('div', { style: { ...m4_VS.row, marginBottom: 8 } },
		      dep_h('span', { style: m4_VS.label }, t('vPreset')),
		      dep_h('select', { style: m4_VS.input, value: '', onChange: onPreset },
		        dep_h('option', { value: '' }, t('vPresetNone')),
		        (props.presets || []).map((p) => dep_h('option', { key: p.key, value: p.key }, p.name))),
		      dep_h('span', { style: m4_VS.badge }, d.kind || 'openai')),
		    dep_h(m4_VField, { label: t('vKey'), value: d.key, onChange: set('key'), placeholder: 'qwen-mm / my-relay' }),
		    dep_h(m4_VField, { label: t('vName'), value: d.name, onChange: set('name') }),
		    dep_h(m4_VField, { label: t('vBaseUrl'), value: d.baseUrl, onChange: set('baseUrl'), placeholder: t('vBaseUrlPh') }),
		    dep_h(m4_VField, { label: t('vEndpoint'), value: d.endpoint, onChange: set('endpoint'), placeholder: t('vEndpointPh') }),
		    dep_h(m4_VField, { label: t('vModelsUrl'), value: d.modelsUrl, onChange: set('modelsUrl'), placeholder: t('vModelsUrlPh') }),
		    dep_h(m4_VField, { label: t('vModel'), value: d.model, onChange: set('model') }),
		    dep_h('div', { style: { ...m4_VS.row, marginBottom: 6 } },
		      dep_h('span', { style: m4_VS.label }, t('vKind')),
		      dep_h('select', { style: m4_VS.input, value: d.kind || 'openai', onChange: (e) => set('kind')(e.target.value) },
		        ['openai', 'mm', 'wanx', 'gen-task', 'pollinations', 'workbuddy', 'trae'].map((k) => dep_h('option', { key: k, value: k }, k))),
		      dep_h('span', { style: m4_VS.label }, t('vSizeSep')),
		      dep_h('select', { style: { ...m4_VS.input, minWidth: 60 }, value: d.sizeSep || 'x', onChange: (e) => set('sizeSep')(e.target.value) },
		        dep_h('option', { value: 'x' }, 'x'), dep_h('option', { value: '*' }, t('vSizeSepAli'))),
		      dep_h('label', { style: { fontSize: 12.5 } }, dep_h('input', { type: 'checkbox', checked: d.free === true, onChange: (e) => set('free')(e.target.checked) }), ' ' + t('vFree'))),
		    // API key 输入框必须受控显示本次输入：旧实现把 value 写死为空串，
		    // 打字毫无反应（状态在变、界面不显）。现绑 d.apiKey，密码型圆点可见；
		    // 仍是只写不读：已保存的 key 不回填，只靠 placeholder 与徽标提示。
		    dep_h(m4_VField, { label: t('vApiKey'), value: d.apiKey || '', onChange: set('apiKey'), placeholder: (d.hasApiKey || d.apiKey) ? t('vKeySavedPh') : t('vKeyEnvPh'), password: true }),
		    dep_h(m4_VField, { label: t('vKeyEnv'), value: d.keyEnv, onChange: set('keyEnv'), placeholder: t('vKeyEnvPhEx') }),
		    dep_h('div', { style: { ...m4_VS.row, marginTop: 8 } },
		      dep_h('button', { style: m4_VS.btnPri, onClick: () => props.onSave(d) }, t('vSaveToList')),
		      dep_h('button', { style: m4_VS.btn, onClick: () => props.onTest(d, false) }, props.testing ? t('vTesting') : t('vTest')),
		      dep_h('button', { style: m4_VS.btn, onClick: () => props.onTest(d, true) }, t('vDeepTest')),
		      dep_h('button', { style: m4_VS.btn, onClick: props.onCancel }, t('vCancel'))),
		    dep_h('div', { style: m4_VS.hint }, d.note || t('vEditorHint')))
		}
		function m4_VendorsApp(props) {
		  const t = props.t
		  const [presets, setPresets] = dep_useState([])
		  const [vendors, setVendors] = dep_useState([])
		  const [draft, setDraft] = dep_useState(null)
		  const [busy, setBusy] = dep_useState(false)
		  const [testResult, setTestResult] = dep_useState(null)
		  const [msg, setMsg] = dep_useState('')
		  const revRef = dep_useRef('')
		  const loadList = async () => {
		    try {
		      const r = await m4_vApi('/imagegen/vendors')
		      if (r.ok) { setPresets(r.presets || []); setVendors(r.vendors || []); revRef.current = r.revision || '' }
		      else setMsg(t('vLoadFail') + (r.error || t('vUnknown')))
		    }
		    catch (e) { setMsg(t('vLoadFail') + e.message) }
		  }
		  dep_useEffect(() => { void loadList() }, [])
		  const persist = async (list) => {
		    if (busy) return
		    setBusy(true)
		    try {
		      const ordered = list.map((v, i) => ({ ...v, order: i }))
		      const r = await m4_vApi('/imagegen/vendors', { vendors: ordered, revision: revRef.current })
		      if (r.ok) {
		        setVendors(r.vendors || ordered); revRef.current = r.revision || ''
		        setMsg(t('vSavedMsg'))
		      } else if (String(r.error || '').includes('已变化')) {
		        setMsg(t('vConflictMsg'))
		        await loadList()
		      } else setMsg(t('vSaveFail') + (r.error || t('vUnknown')))
		    } catch (e) { setMsg(t('vSaveFail') + e.message) }
		    setBusy(false)
		  }
		  const move = (i, dir) => { const l = vendors.slice(), j = i + dir; if (j < 0 || j >= l.length) return; const t = l[i]; l[i] = l[j]; l[j] = t; void persist(l) }
		  const toggle = (i) => { const l = vendors.slice(); l[i] = { ...l[i], enabled: l[i].enabled === false }; void persist(l) }
		  const remove = (i) => { void persist(vendors.filter((_, x) => x !== i)) }
		  const edit = (v) => { setDraft(m4_vClone(v)); setTestResult(null) }
		  const addNew = () => { setDraft({ key: '', name: '', baseUrl: 'https://', endpoint: '/v1/images/generations', modelsUrl: '/v1/models', model: '', kind: 'openai', sizeSep: 'x', free: false, apiKey: '', keyEnv: '', id: 'new-' + Date.now(), enabled: true, order: 999 }); setTestResult(null) }
		  const saveDraft = (d) => { const l = vendors.slice(), i = l.findIndex((v) => v.id === d.id); if (i >= 0) l[i] = d; else l.push(d); void persist(l); setDraft(null); setTestResult(null) }
		  const runTest = async (d, deep) => { setBusy(true); setTestResult(null); try { setTestResult(await m4_vApi('/imagegen/test', { vendor: d, deep })) } catch (e) { setTestResult({ ok: false, steps: [{ label: '请求', status: 'fail', detail: e.message }] }) } setBusy(false) }
		  const poolCount = vendors.filter((v) => String(v.key || '').startsWith('pool-')).length
		  const summary = t('vSummary').replace('{n}', String(vendors.length)).replace('{p}', String(poolCount))
		  return dep_h('div', null,
		    dep_h('div', { style: m4_VS.title }, t('vTitle')),
		    dep_h('div', { style: { ...m4_VS.hint, marginBottom: 4 } }, summary),
		    dep_h('div', { style: { ...m4_VS.hint, marginBottom: 10 } }, t('vPoolHint')),
		    vendors.map((v, i) => dep_h('div', { key: v.id || i, style: m4_VS.card },
		      dep_h('div', { style: { ...m4_VS.row, gap: 6 } },
		        dep_h('span', { style: { ...m4_VS.badge, minWidth: 22, textAlign: 'center' } }, String(i + 1)),
		        dep_h('strong', { style: { fontSize: 13, flex: '1 1 120px' } }, v.name || v.key),
		        String(v.key || '').startsWith('pool-')
		          ? dep_h('span', { style: { ...m4_VS.badge, ...m4_VS.good } }, t('vPoolBadge'))
		          : null,
		        dep_h('span', { style: { ...m4_VS.badge, ...(v.enabled === false ? m4_VS.bad : m4_VS.good) } }, v.enabled === false ? t('vDisabledBadge') : (v.free ? t('vFreeBadge') : ((v.hasApiKey || v.apiKey) ? t('vHasKey') : t('vNoKey'))))),
		      dep_h('div', { style: { ...m4_VS.hint, marginTop: 4, wordBreak: 'break-all' } },
		        `${v.kind || 'openai'} · ${v.baseUrl || ''}${v.endpoint || ''}`,
		        Array.isArray(v.models) && v.models.length > 0
		          ? ` · ${t('vModelCount').replace('{n}', String(v.models.length))}`
		          : (v.model ? ` · ${t('vModelWord')} ${v.model}` : '')),
		      dep_h('div', { style: { ...m4_VS.row, marginTop: 8, gap: 6 } },
		        dep_h('button', { style: m4_VS.btn, onClick: () => move(i, -1), disabled: i === 0 || busy }, '↑'),
		        dep_h('button', { style: m4_VS.btn, onClick: () => move(i, 1), disabled: i === vendors.length - 1 || busy }, '↓'),
		        dep_h('button', { style: m4_VS.btn, onClick: () => toggle(i) }, v.enabled === false ? t('vEnable') : t('vDisable')),
		        dep_h('button', { style: m4_VS.btn, onClick: () => void runTest(v, false) }, t('vTest')),
		        dep_h('button', { style: m4_VS.btn, onClick: () => edit(v) }, t('vEditBtn')),
		        dep_h('button', { style: { ...m4_VS.btn, ...m4_VS.bad }, onClick: () => remove(i) }, t('vDelete'))))),
		    dep_h('div', { style: { ...m4_VS.row, margin: '10px 0' } },
		      dep_h('button', { style: m4_VS.btnPri, onClick: addNew }, t('vAddNew')),
		      dep_h('button', { style: m4_VS.btn, onClick: () => void loadList() }, t('vRefresh')),
		      dep_h('button', { style: m4_VS.btn, onClick: () => { if (busy) return; void persist([]) } }, t('vRestore'))),
		    draft ? dep_h(m4_VEditor, { t, draft, setDraft, presets, onSave: saveDraft, onCancel: () => setDraft(null), testing: busy, onTest: runTest }) : null,
		    testResult ? dep_h('div', { style: m4_VS.card },
		      dep_h('div', { style: { ...m4_VS.title, ...(testResult.ok ? m4_VS.good : m4_VS.bad) } }, testResult.ok ? t('vTestOk') : t('vTestFail')),
		      (testResult.steps || []).map((s, i) => dep_h('div', { key: i, style: { fontSize: 12, ...(s.status === 'ok' ? m4_VS.good : s.status === 'fail' ? m4_VS.bad : m4_VS.warn) } }, `[${s.status}] ${s.label} — ${s.detail}`)),
		      dep_h('div', { style: m4_VS.hint }, testResult.hint || '')) : null,
		    msg ? dep_h('div', { style: { ...m4_VS.hint, ...m4_VS.good } }, msg) : null)
		}

		// 设置页：一张卡 + 顶部分页。以前所有内容（各通道模型、密钥、两块 JSON、
		// 供应商列表）堆在同一条长滚动里，找一项要翻很久；现在按用途分四页，
		// 每页只放一类设置，保存/放弃始终在卡片底部。
		const m5_PANES = [
		  ['models', 'paneModels'],
		  ['keys', 'paneKeys'],
		  ['json', 'paneJson'],
		  ['vendors', 'paneVendors'],
		]
		function m5_SettingsApp(props) {
		  const t = props.t
		  const [pane, setPane] = dep_useState('models')
		  return dep_h('section', { style: m1_cardStyles.card },
		    dep_h('div', { style: m1_cardStyles.paneBar },
		      m5_PANES.map(([key, labelKey]) => dep_h('button', {
		        key,
		        type: 'button',
		        style: { ...m1_cardStyles.paneBtn, ...(pane === key ? m1_cardStyles.paneBtnOn : {}) },
		        onClick: () => setPane(key),
		      }, t(labelKey)))),
		    pane === 'vendors'
		      ? dep_h(m4_VendorsApp, { t })
		      : dep_h(__ns_1.ImagegenCard, { ...props, pane }))
		}

		function m4_apply(ctx) {
		
		  const form = ctx.configForms.get(__ns_3.IMAGEGEN_NS)
		  const t = ctx.locale.bind(m4_COPY_NS)
		
		  ctx.effect(
		    () => ctx.locale.register(m4_COPY_NS, m4_dictionaries),
		    'imagegen: card m4_dictionaries',
		  )
		
		  const face = () => ({
		    hooks: {
		      imagegenCard: {
		        getSnapshot: () => form.getSnapshot(),
		        subscribe: (listener) => form.subscribe(listener),
		      },
		    },
		
		    save: (ops) => form.mutate(ops),
		
		    discard: () => {},
		  })
		
		  ctx.slots.inject('settings.section', () => ctx.slots.register({
		    name: 'settings.section',
		    id: __ns_3.IMAGEGEN_NS,
		    order: 60,
		    label: () => t('title'),
		    locale: m4_COPY_NS,
		    inject: face,
		  }, m5_SettingsApp))
		
		  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
		    name: 'tool.call.toolview',
		    key: 'generate_image',
		    locale: m4_COPY_NS,
		  }, __ns_2.GenerateImageToolview))
		}
		module.exports.inject = m4_PLUGIN_INJECT;
		module.exports.buildSaveOps = __ns_3.buildSaveOps;
		module.exports.modelAliasRows = __ns_3.modelAliasRows;
		module.exports.modelOf = __ns_3.modelOf;
		module.exports.modelOverridePresent = __ns_3.modelOverridePresent;
		module.exports.customProvidersText = __ns_3.customProvidersText;
		module.exports.emptyDrafts = __ns_3.emptyDrafts;
		module.exports.apply = m4_apply;

		})();
		return module.exports;
	},
});
