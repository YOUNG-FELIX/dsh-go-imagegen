# dsh-go-imagegen

> Forked from **@little-traincar/dsh-imagegen@0.4.1** (MIT), originally adapted for dsh-go by **ccch1mneyyy**, now maintained by **young-felix**. The original copyright notice remains in [LICENSE](LICENSE).

[English](README.md) | [简体中文](README.zh.md)

Image, video and speech picker for DSH / dsh-go. Version **0.7.0**.

## Safety and billing semantics

- A generation is submitted **once**. Paid POSTs, asynchronous task creation and Pollinations image GETs are not replayed on timeout, 429 or 5xx.
- Explicit `provider + model` calls use exactly that pair. `provider=auto` selects only the initial candidate. Failures return the reason and alternatives; switching requires another user-confirmed call.
- A failed image stops the remaining items in a multi-image call. Earlier successes are preserved and reported.
- Prompts are never silently softened or rewritten after an upstream error.
- `no_logo` and local watermark removal were removed. The plugin does not claim to remove upstream watermarks.
- Generic video task ids are persisted before polling. `generate_video(task_id="…")` resumes polling without another POST.
- Provider reads/modifications/writes are serialized and committed with a 0600 temporary file plus atomic rename.

## Host provider discovery

The plugin reads `llm-pi-ai.providers` from every enabled DSH profile, accepting both object maps and array entries. It builds OpenAI-compatible image endpoints, preserves `gen-task`, WorkBuddy and Trae types, and reuses host credential references instead of copying secrets.

WorkBuddy uses its vault and official `/v3/config`; Trae is a real provider (kind `trae`, model `seedream_5`) backed by the account token in `~/.dsh/.trae-auth.<region>.json`, calling Ark `tool_text_to_image` and spending account credits per image. Other plugins are discovered when they expose their provider through the host pool. Private plugin credentials that are not exposed to that pool are not scanned.

Models are classified from tags, domain, input/output modalities, endpoints and names. Image and video models are shown separately. Read-only probe results distinguish **verified** from **pending**; a timeout is not reported as verified.

## Native panel

The Create tab has three separated sections:

1. **Image**
2. **Video**
3. **Speech**

Each section shows provider capsules. Tapping a provider reveals its model capsules. Model actions carry explicit tool/provider/model arguments, so same-named models from different gateways remain distinct.

## Tools

- `generate_image` (when the upstream reports usage — currently WorkBuddy — the result includes the round's credit total and announces it; nothing is estimated when usage is absent)
- `generate_video` with resumable `task_id`
- `imagegen_models`
- `imagegen_status`
- `imagegen_vendor_test` (`deep:true` performs one real generation)
- Host bridges: `workbuddy_draw_image` (extra `image` input for edits), `workbuddy_draw_video`, `generate_audio`

Example:

```text
generate_image(
  prompt="a blue whale, next-generation character concept art",
  provider="my-relay",
  model="gpt-image-2",
  aspect="2:3",
  quality="high"
)
```

## Custom providers

Main fields: `key`, `name`, `kind`, `baseUrl`, `endpoint`, `modelsUrl`, `model`, `models`, `keyEnv`, `apiKey`, `free`, `supportsImage`, `sendWatermark`, and `maxEdge`.

Supported kinds are `openai`, `mm`, `wanx`, `pollinations`, `gen-task`, `workbuddy`, and `trae`. Existing keys are never echoed into the web or native settings views.

## Download and local-file boundaries

- HTTP(S) only; every redirect is checked again.
- Private, loopback, multicast, link-local, metadata and IPv4-mapped IPv6 destinations are blocked for public providers.
- Validated DNS addresses are pinned to the socket connection.
- Images are limited to 32MB and checked as PNG/JPEG/WebP; videos are limited to 128MB and checked for an MP4 `ftyp` box.
- Local reference images are limited to the workspace, `/sdcard`, and the host attachment cache; maximum 6MB with real type checks.
- Settings HTTP routes require both a loopback peer and an exact loopback Host.

Default output directories are `/sdcard/Download/DSH-Go/generated-images` and `generated-videos`. Image writes use temporary files and atomic rename.

## Install and reload

```bash
dsh plugin --profile web add ./
# Restart the web profile after changing lib/*.js or lib/*.mjs.
# Reopen the native panel to rebuild its static view.
```

## Offline checks

```bash
npm run smoke
npm run check:native
```

The smoke suite uses local fixtures only. It covers single submission, DNS pinning, IPv6/SSRF checks, reference files, strict model selection, video resume, concurrent atomic writes and the three-section picker.

`lib/client.js` is maintained directly; no missing source generator is required.

## Uninstall

```bash
dsh plugin --profile web remove dsh-go-imagegen
```

Generated files and imagegen settings remain until the user explicitly removes them.

## Acknowledgements

This project is a fork of **@little-traincar/dsh-imagegen** (v0.4.1) by the
little-traincar contributors, used under the MIT License. The dsh-go
adaptation was originally developed by **ccch1mneyyy**; the package is now
maintained and published by **young-felix**. Upstream copyright notices are
preserved in [LICENSE](LICENSE).

## License

[MIT](LICENSE)
