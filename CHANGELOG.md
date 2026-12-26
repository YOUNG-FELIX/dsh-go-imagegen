## 0.7.3

## 0.7.5 - 2026-12-13

- feat: 按类型分目录落盘。`outDir` 改为基目录（留空默认 `/sdcard/Download/DSH-Go`，无此目录的主机回落到用户主目录），图片/视频/音频分别写入 `generate_image/`、`generate_video/`、`generate_audio/` 子目录（自动创建）；新增可选 `imageDir` / `videoDir` / `audioDir` 单项覆盖，优先级：单项目录 > outDir + 子目录 > 默认基目录。`/imagegen/<file>` 静态路由同步指向图片目录；自检输出新增 `dirs` 三个实际目录。
- ⚠️ 行为变更：旧版 `outDir` 直接就是落盘目录，新版会多一层 `generate_*` 子目录，老用户升级后文件位置会变。迁移建议：把 `outDir` 指向原目录的父目录，或用 `imageDir`/`videoDir`/`audioDir` 固定旧路径。


## 0.7.4 - 2026-12-13

- fix(meta): 放宽 engines.dsh 上界到 <0.4.0-0，兼容 dsh 0.3.0-rc.1（此前 <0.3.0-0 会让插件在 0.3.0 系宿主下被整包跳过）


- 修正：方舟首帧 / 首尾帧生成不再传 `ratio`（方舟规定输出比例跟随首帧图，传了会 400 InvalidParameter.TaskTypeConstraint）。
- 新增：App 附件目录 `$DSH_HOME/attachments` 加入参考图白名单，聊天里直接带的图可以当首帧/改图参考。

## 0.7.1 — 2026-12-11

## 0.7.2

- 新增：`generate_video` 支持火山方舟（宿主池 ark 供应商）通道——提交 `POST {base}/contents/generations/tasks`、轮询 `GET .../tasks/{id}`，按方舟契约组装 `content[]`、`ratio`、`duration`、`resolution`、`watermark:false`。
- 新增：方舟通道支持**图生视频-首帧**，`image` 入参走 `content[{type:'image_url',image_url:{url},role:'first_frame'}]`，支持公网 URL 与本地图转 data URI。
- 修复：非 WorkBuddy 通道传 `image` 一律报错的限制，现在只对真正不支持的通道生效。
- 回归：新增方舟视频用例（提交体形状、首帧 role、恢复不重提、MP4 校验），离线回归 24 项全过。


### 修复

- **宿主池供应商全部读不到（根因）**：自研 YAML 解析器遇到标量折行就结束整块。
  `cordis.patch.yml` 里 `dsh-connect-workbuddy` 的 `descriptionEn` 恰好是跨行的，
  于是它后面的 `llm-pi-ai.config.providers` 整段丢失，宿主池读到 0 家。
  解析器改为跳过续行；火山 / OPENCODE / nachoneko / agnes 国际 / agnes 国内五家恢复正常。
- **点「刷新」像没反应**：原先要等满 12 秒探测才回话，而 App 约 3 秒后就不再等界面。
  现在 1.2 秒内一定回话，探测在后台继续；15 秒内的结果直接回显，不重发 /models。
  宿主池读取失败也不再挡住刷新。
- **宿主池读失败会误删已存供应商**：只在「确实读到宿主配置」时才按池子剪掉 `pool-*`；
  解析失败或文件缺失时保留上次的清单（以前会从运行时列表里静默剔除）。

### 变更

- **网页设置页按页拆分**：模型 / 密钥 / 自定义 JSON / 供应商不再堆成一条长滚动，
  顶部改为「模型 · 通道密钥 · 自定义/JSON · 供应商」四页，保存按钮始终在底部；
  供应商条目改为两行式（名称+状态徽标 / 地址+模型数 / 操作），并显示「共 N 家，其中 M 家来自宿主池」。
- **原生面板模型块折叠**：单家供应商默认只列前 8 个模型，点「显示全部 N 个」再展开，
  几十个模型的供应商不会再把面板拉成一长条。

## 0.7.0 — 2026-12-10

### 新增

- **WorkBuddy 视频与改图并入画师**：`generate_video` 新增 WorkBuddy 直连通道
  （文生视频 / 首帧图生视频，任务账本与恢复语义与其它视频通道一致，完成时
  播报实际积分）；`generate_image` 带参考图时 WorkBuddy 走 `/v2/images/edits`
  改图。面板里 WorkBuddy 的视频行与生图/改图行都改为指向画师自己的工具，
  不再让模型去调用桥接插件的 `workbuddy_draw_video` / `workbuddy_draw_image`。
- **WorkBuddy 视频尾帧、参考素材与多图改图补全**：`generate_video` 新增
  `last_image`（尾帧）、`reference_images` / `reference_videos` /
  `reference_audios`（参考模式）参数，payload 与桥接契约同形；提交前按所选
  模型在官方目录里的 `videoGeneration` 声明校验（未声明支持的素材类型、
  超过张数上限、声明不许混用等情况直接拒绝、不发请求）。参考视频/音频的
  http(s) URL 原样传，本地文件先过与参考图相同的允许目录校验再按扩展名
  转 data URL。`generate_image` 新增 `images` 多图入参：WorkBuddy 改图把
  全部参考图以 image 数组发往 `/v2/images/edits`；其它通道收到多张参考图
  时明确报错，不静默丢图。非 WorkBuddy 通道收到尾帧/参考素材参数同样
  明确拒绝。
- **积分汇报**：WorkBuddy 生图后，结果里会播报本轮实际消耗的积分（多张按合计），
  数据来自上游响应的 `usage.credit`；上游没返回用量时不播报、不估算。
- **模型别名真正生效**：设置里 `models` 的 `"<通道>/<别名>"` 定义现在会被运行时解析，
  `generate_image` 的 `model` 可直接传别名；别名与真实模型 id 同名时以真实 id 为准。
- **网页设置页合并**：原来分开的「imagegen」与「供应商与优先顺序」两张卡合并为一个
  设置界面（通道与密钥 / 模型设置 / 供应商与优先顺序分区呈现），功能不变。

### 修复

- 元数据分类出的视频模型（如宿主池里名字看不出类型的视频模型）现在能被
  `generate_video` 正确选中，此前这类模型会被静默漏掉。
- 配置的默认供应商被删除或停用时，不再让每次调用都报「未知供应商」，
  改为回退自动选择并在结果里说明。
- 网页设置：供应商编辑里的 API key 输入框现在能正常输入并显示（密码圆点）；
  类型 kind 下拉补齐 `gen-task` / `workbuddy` / `trae`；
  models 明细的合法性校验改用正确的校验规则。
- qwen 通道默认模型口径与运行时统一为 `wan2.7-image-pro`（通义万相）。
- Trae 的 token 已过期时，生成会直接给出「登录已过期」提示，不再拿着失效 token 请求上游。
- 参考图允许目录补上宿主声明的工作区（`DSH_WORKSPACE`），工作区不在 `~/workspace` 时不再误拒。
- 供应商探测改为并发，多家慢网关不再把整页探测拖成串行等待；
  模型发现缓存改为按供应商独立计时。
- 视频任务账本固定到 DSH_HOME 下（旧位置的任务会自动迁入），改输出目录不再丢任务。
- 面板与运行时统一了「有没有 key」的判定口径（同一套凭据路径与 key 名表），
  不再出现面板说有、运行时说没有的情况。
- 工具说明补实话：尺寸降档重提的唯一例外、免费源固定排链尾、`provider="qwen"` 的
  别名行为、size 参数的实际裁剪规则，都与代码行为一致。

### 变更

- 原生设置页移除了从未显示过的供应商字典接线（地址/Key/模型/优先级/停用列表）；
  这些配置仍可在网页设置页修改，供应商排序与启停仍在原生面板管理。
- 画师面板插入指令去掉写死的积分单价与个人角色设定描述，改为中性表述。

## 0.6.3 — 2026-12-09

- 不再写死尺寸上限：Trae / WorkBuddy 都是「先发用户要的尺寸」，上游回「尺寸不支持」才降一级重试一次
  （Trae → `2k` 预设，WorkBuddy → `1024x1024`），并把学到的更小上限记进内存，下次调用直接夹紧。只有
  尺寸类 400 才降级，其它错误原样抛出，不猜、不换供应商。
- Trae 补上 `seed` 透传（实测该端点接受）。
- 其它通道核对：OpenAI 兼容（agnes / pool-custom-* / 自定义）本来就透传 size / seed / image；
  pollinations 走 GET 的 width/height/seed；m(m) 走 parameters.size/seed；count 一直是本地循环
  N 次提交（不是上游 n 参数），每个通道都一样。

## 0.6.2 — 2026-12-09

- 修：WorkBuddy / 混元 v3 家族的尺寸上限被写死成 1MP（1048576），导致 quality=ultra 也被压成 836x1254。
  实测 alpha 与 v3.0-art 都能出 4.19MP（1672x2508 → 1664x2496、2048x2048 通过；2048x3072 = 6.29MP 被 400 拒），
  上限改为 4096 边长 / 4194304 像素。

## 0.6.1 — 2026-12-09

- Trae 生图带 `watermark: false`（Ark 原生参数，默认 true），出图不再烧右下角「AI生成」角标。
  实测：同一端点同一提示词，带该参数出图四角干净；不带则右下角有角标。
- 说明：WorkBuddy/混元的水印**去不掉**，`LogoAdd:0` 与 `watermark:false` 都被上游忽略（实测出图仍带「AI生成 WORKBUDDY」）。

# Changelog

## 0.6.0 — 2026-12-09

### Trae 接入成真供应商：面板里点 Trae 就是 generate_image

- 以前画师面板有一条 `trae_draw_image` 的「工具行」，选它只往输入框插一句
  「直接用 trae_draw_image 工具生成」。那句话会让模型绕开画师自己——
  画幅、尺寸、清晰度、输出方式这些参数全都不生效，图也只落到会话目录。
- 现在 Trae 按 `kind: 'trae'` 接入供应商表（模型 id `seedream_5`，预设
  `preset-trae`），token 读 Trae 插件镜像的 `~/.dsh/.trae-auth.<region>.json`，
  生成走 `/api/ide/v1/tool_text_to_image` → `/api/ide/v1/get_resource_url`
  → 下载字节。于是 `generate_image` 的尺寸/画幅/落盘全部生效，
  产物直接进 `~/.dsh/generated-images`（`/sdcard/Download/DSH-Go/generated-images`）。
- 尺寸比通用算法多一条「下限」：Ark 只收 [3686400, 16777216] 像素，
  21:9 这类按上限算出来只有 2.8MP 的画幅会被拒。新增 `resolveTraeImageSize`
  等比放大到下限再缩回上限，比例不变。
- `/get_resource_url` 是免费的同链鉴权探针：面板探测用它判登录态
  （200 = ✓已验证，401/403 = ✗ 无 key），不消耗积分。
- 图片行长文案统一回到 `generate_image` 分支；`workbuddy_draw_image` 那行
  保留，因为它多一个 image 入参（改图），generate_image 的 workbuddy 分支还没接改图。

## 0.5.2 — 2026-12-08

### 修复代理 fake-ip 下图片下载被误拦

- 手机开着 Clash / Surge / sing-box 这类代理时，本机 DNS 被接管成 fake-ip，
  所有域名（包括上游返回的 COS 图床）都解析到 `198.18.0.0/15`。
  画师原来把这一段当内网直接拒绝，导致 `generate_image` 走 workbuddy 时
  上游已经出图并扣了积分，却在下载环节报「拒绝下载指向内网的内容」。
- `resolveTarget` 新增 `fakeip` 判定：仅当解析结果**全部**落在 `198.18.0.0/15`
  时认定为代理接管，放行下载；混入真内网地址仍按内网拒绝。
  `10/127/169.254/172.16/192.168` 等真内网段的拦截逻辑不变。
- 回归新增 5 条断言：`198.18.0.64` / `198.19.255.254` 判 fakeip、
  `10.0.0.5` / `192.168.1.1` / `127.0.0.1` 仍判 private，
  `assertSafeUrl` 对真内网仍抛错、对 fakeip 放行。

## 0.5.1 — 2026-12-08

### 生成页回到折叠列表

- 撤掉 0.5.0 的「供应商胶囊 + 再点模型」两层胶囊：恢复每家供应商一个折叠块，
  标题为「供应商名 · 模型数」，点开就是模型列表，点一行即选中，回到 0.4.x 的手感。
- 折叠块内仍保留副标题（调用方式）与右侧状态（已验证 / 工具 / 免费）。
- 有可用模型的供应商排在前，每区第一家默认展开；语音区同样折叠。
- 删除不再需要的供应商胶囊 action 与 `openProvider` 状态，面板节点从 81 降到 70。

## 0.5.0 — 2026-12-08

### 计费与调用语义

- 每次图片、视频或 Pollinations 生成只提交一次；网络错误、429/5xx、轮询或下载中断不再触发自动重发。
- 删除失败后自动换供应商、换模型和改写 prompt 的行为。`auto` 只负责首次透明选择；替代组合通过 `alternatives` 返回，由用户确认后再次调用。
- `provider:auto + model` 只会选择声明了该模型的供应商。显式模型原样发送。
- 多张图片逐张生成；某张失败后停止剩余张数，已保存结果继续保留。
- 通用视频任务在提交后立即持久化 task id；`generate_video(task_id=...)` 只恢复轮询/下载，不再次 POST。账本队列按文件全局共享，并发任务不再互相覆盖。
- 非幂等提交（图片、视频、异步任务、Pollinations GET）禁止自动跟随 307/308，避免 fetch 原样重发 body 造成第二次扣费。
- `generate_video` 未显式指定供应商时按配置的 `defaultProvider` 选择，不再固定落到第一家视频通道。
- 可用性状态区分 `verified=true` 的只读实测与“待验证”，避免把有 key 或超时写成已实测可用。

### 宿主供应商与原生面板

- 扫描所有 profile 的 `llm-pi-ai.providers`，兼容映射和数组两种写法，web profile 优先；同 key/同 host 去重。
- 合并声明模型和 `/models` 实测目录，按 tags、modalities、domain 和名称识别图片/视频，过滤文本、3D、音频模型。
- WorkBuddy 与 Trae 保留专用插件桥；其它供应商走各自的 OpenAI 兼容或异步任务协议，不复制宿主密钥。
- 原生面板改为“图片 → 视频 → 语音”三区；先显示供应商胶囊，点选后只展开该供应商的模型。
- 宿主池的启停与排序会保留，宿主侧删除的池供应商自动从面板消失；WorkBuddy 条目始终以官方目录为准。
- 模型插入统一使用 `pick + args`，同时携带 tool、provider、model；同名模型按供应商分别保留。
- 移除虚构的默认视频条目和重复旧动作。

### 安全与可靠性

- HTTP 管理路由同时检查真实远端地址和精确 Host。
- 图片/视频 URL 下载按 IPv4、IPv6、映射地址分别拦截私网；DNS 结果固定到连接 lookup，每次重定向重新验证。
- 所有 API、图片和视频响应流式限长；图片检查 PNG/JPEG/WebP 魔数，视频检查 MP4 `ftyp`。
- 本地参考图限制在工作区、手机存储和宿主附件目录，检查真实路径、普通文件、6MB 上限及格式。
- 网页 `customProviders` 密钥不回显；保存时恢复原密钥。密钥输入框留空只表示“不改”，不再生成 `unset` 把已存 key 删掉。
- 供应商管理接口要求同源 Host/Origin 与自定义请求头，并以 revision 校验防止旧快照覆盖并发修改。
- 供应商配置与视频账本使用串行读改写、0600 临时文件和原子替换；保存设置时失败项留在暂存区，不会连带清空。
- 图片、视频、语音结果采用临时文件后改名，避免中断留下半文件。

### 移除与清理

- 移除 `no_logo`、`stripWatermark`、`lib/delog.py` 和全部本地去水印逻辑。水印完全由上游决定。
- 删除静默 prompt soften、旧折叠分组代码和过期“自动降级”文案。
- WorkBuddy `*-edit` 不再冒充已接通的图生图；官方 `workbuddy_draw_image` 桥继续负责编辑图。
- 补齐 `scripts/smoke.mjs`、`scripts/check-native.mjs`、中英文 README 和分发元数据。

### 验证

- 17 组离线回归，覆盖单次提交与 307/308 不跟随、视频供应商选择优先级、DNS 固定、SSRF、参考图、严格模型选择、宿主去重、视频恢复、并发写、三区面板、密钥保留与空草稿不删 key、清理项。
- 真实宿主配置只读复核：自动发现 Nachoneko、OpenCode、Ark 等供应商的图片/视频模型；3D/音频不会混入图片区。
- 原生检查器通过（清单 312 B，无 schema 外字段）；真实面板数据约 81 节点、10KB，低于 120 节点与 32KiB 预算。
