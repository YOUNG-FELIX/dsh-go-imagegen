# dsh-go-imagegen（画师）

> 基于 **@little-traincar/dsh-imagegen@0.4.1**（MIT）修改，dsh-go 适配最初由 **ccch1mneyyy** 开发，现由 **young-felix** 维护。原版权声明保留在 [LICENSE](LICENSE)。

[English](README.md) | [简体中文](README.zh.md)

DSH / dsh-go 的图片、视频与语音面板。当前版本：**0.7.0**。

## 0.5.0 的行为变化

- **一次生成只提交一次**：计费 POST、异步任务提交、Pollinations 的 GET 生成都不会因超时或 429/5xx 自动重发。
- **不自动换源**：显式 `provider + model` 只调用该组合；`provider=auto` 只负责首次选择。失败后返回原因和可选候选，由用户决定是否换模型/供应商。
- **多张图片遇错即停**：前面已经成功的图片仍保留；当前张失败后，不再继续提交后面的张数。
- **不再改写提示词**：报错时不会自动删减、软化 prompt。
- **移除 `no_logo`**：插件不再裁切、回填或声称去除上游水印。`watermark:false` 仍作为普通上游请求字段按通道能力发送。
- **视频任务可恢复**：通用 `/v1/videos` 任务在拿到 id 后立即落盘；轮询中断会返回 `task_id`，再次调用 `generate_video(task_id="…")` 只恢复轮询，不重新提交。
- **原生面板三区**：图片 → 视频 → 语音，以分隔线隔开；每区先显示供应商胶囊，点供应商后再选模型。

## 自动汇总宿主供应商

启用“自动发现模型”后，插件读取所有启用 DSH profile 的 `llm-pi-ai.providers` 配置，兼容对象表与数组表：

- 自动生成 OpenAI 兼容图片端点，并保留 `gen-task`、WorkBuddy、Trae 的特殊类型。
- web profile 与宿主凭据优先；同一 host 已手工配置时不重复添加。
- 密钥仍留在宿主凭据中，通过原有 `keyEnv` 引用，不复制进供应商 JSON。
- WorkBuddy 直接读其专用 vault 与官方 `/v3/config`；Trae 读 `~/.dsh/.trae-auth.<region>.json` 里的账号 token，以 `kind: "trae"` 供应商接入（模型 `seedream_5`，走 Ark `tool_text_to_image`，按张扣账号积分）。
- 其他插件只要把 provider 写进宿主 `llm-pi-ai.providers`，就与数组配置一样被自动发现；插件私有且未暴露给宿主池的凭据不会被扫描。

模型识别综合使用 `tags`、`domain`、输入/输出 `modalities`、端点及模型名。`/models` 中的图片模型自动列出，视频模型进入视频区；用户手工声明的模型会保留。状态分为“已验证”和“待验证”，超时不再直接显示为已验证。

## 工具

- `generate_image`：生成图片。上游返回用量时（目前 WorkBuddy），结果会带本轮积分消耗并播报；上游没报就不估算。`model` 可传设置里定义的别名（models 的 `"<通道>/<别名>"` 键）。
- `generate_video`：通用 OpenAI 风格 `/v1/videos`，支持 `task_id` 恢复。
- `imagegen_models`：列出图像/视频模型及本次探测结论。
- `imagegen_status`：key、端点、优先级与验证状态摘要。
- `imagegen_vendor_test`：检测供应商；只有 `deep:true` 才真实生成。
- `workbuddy_draw_image`（多一个 `image` 入参，用于改图）、`workbuddy_draw_video`、`generate_audio`：由对应桥接/宿主工具提供，面板只负责插入明确调用指令。
- Trae 不再走 `trae_draw_image` 桥接，就是普通供应商：`generate_image(provider="trae", model="seedream_5")`，同样受面板「尺寸 / 画幅 / 输出方式」控制。

### 显式生图示例

```text
generate_image(
  prompt="一只蓝色鲸鱼，次世代角色概念图",
  provider="my-relay",
  model="gpt-image-2",
  aspect="2:3",
  quality="high"
)
```

失败时工具会说明实际调用的组合和可选候选，不会自行换到另一家。确认后再用新的 `provider/model` 发起一次调用。

### 恢复视频

```text
generate_video(task_id="task_xxx")
```

任务账本位于 DSH_HOME 下的 `dsh-go-imagegen/video-tasks.json`（默认 `~/.dsh/dsh-go-imagegen/video-tasks.json`），不随输出目录变化；仅保存 task id、供应商、模型、状态与路径，不保存提示词或密钥。账号取消、进程停止时，已提交的远端任务是否结束仍由上游决定。

## 自定义供应商

在原生“供应商”页新增/编辑，或通过网页设置 API 写入。主要字段：

| 字段 | 说明 |
|---|---|
| `key` / `name` | 唯一标识与显示名 |
| `kind` | `openai` / `mm` / `wanx` / `pollinations` / `gen-task` / `workbuddy` / `trae` |
| `baseUrl` / `endpoint` | OpenAI 兼容服务地址与完整生成端点 |
| `modelsUrl` | 只读模型目录；未填写时从端点推导 |
| `model` / `models` | 默认模型与可选模型清单 |
| `keyEnv` / `apiKey` | 凭据变量名或直接密钥；界面不回显已有密钥 |
| `free` | 本地/免费端点免 key |
| `supportsImage` | 显式声明是否接受参考图 |
| `sendWatermark` | 是否向上游发送 watermark 字段 |
| `maxEdge` | 最长边上限 |

供应商列表采用串行“读 → 改 → 临时文件 → 原子替换”，文件权限 0600，网页与原生面板共用同一份配置。

## 下载与本地文件边界

- 图片/视频 URL 仅接受 http(s)，每轮重定向都重新检查。
- 同时拦截 IPv4、IPv6、IPv4-mapped IPv6 的回环、私网、组播、链路本地与云元数据地址。
- DNS 校验结果固定到该次 socket 连接，避免校验后重新解析到另一个地址。
- 公网供应商返回私网结果地址时拒绝下载；用户明确配置的本地供应商可使用本机结果地址。
- 图片单张上限 32MB，校验 PNG/JPEG/WebP 魔数；视频上限 128MB，校验 MP4 `ftyp`。
- 本地参考图限工作区、`/sdcard` 与宿主附件缓存，单张 6MB；文件、data URI 都检查真实类型和大小。
- 设置 HTTP 路由同时校验真实远端地址与精确 Host，仅接受本机回环请求。

## 输出与保存

默认图片目录：`/sdcard/Download/DSH-Go/generated-images`；视频目录：`/sdcard/Download/DSH-Go/generated-videos`。图片先写同目录临时文件再原子重命名。输出方式可选内嵌附件、仅链接、只落盘。

## 安装与重载

```bash
dsh plugin --profile web add ./
# 修改 lib/*.js / *.mjs 后需重启 web profile；重新打开原生面板会重建静态视图。
```

## 离线验证

```bash
npm run smoke
npm run check:native
```

`npm run smoke` 使用本地 fixture，不访问真实供应商、不消耗积分。覆盖单次 POST、Pollinations 单提交、DNS 固定、IPv6/SSRF、参考图、严格模型选择、视频恢复、并发原子写及三区面板。

浏览器客户端 `lib/client.js` 当前直接维护，不再依赖仓库中不存在的生成源码。

## 卸载

```bash
dsh plugin --profile web remove dsh-go-imagegen
```

生成文件与 imagegen 配置默认保留，需要清理时由用户另行确认。

## 致谢与来源

本项目是 **@little-traincar/dsh-imagegen**（v0.4.1）的 fork，原作者为
little-traincar contributors，遵循 MIT 许可证使用。dsh-go 适配最初由
**ccch1mneyyy** 开发，现由 **young-felix** 维护与发布。上游版权声明
完整保留在 [LICENSE](LICENSE) 中。

## License

[MIT](LICENSE)
