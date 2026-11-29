# HTTP API（`/studio/*`）

studio-forge 的全部能力都挂在一个 HTTP 命名空间下：**面板 `lib/client.js` 调的就是这些路由**，没有第二套私有接口。所有响应都是 JSON（`cache-control: no-store`），失败一律 `{ ok: false, code, message? }`，不返回 HTML 错误页。

本文件被 `tools/doc-align.mjs` 的 D21 检查项对账：代码里注册了路由而这里没写，门禁直接红。

## 通用约定

| 项 | 约定 |
| --- | --- |
| 前缀 | `/studio/` |
| 请求体 | JSON；解析失败 → HTTP 400 `BAD_JSON` |
| 方法不符 | HTTP 405 `METHOD_NOT_ALLOWED` |
| 处理函数抛异常 | HTTP 500 `ROUTE_ERROR` + `message` |
| 业务性拒绝 | HTTP 200 + `{ ok: false, code }` |

业务拒绝走 200 是刻意的：这类结果要由面板原样展示给用户（例如「先去对话里冻结」），不能被 HTTP 层当成故障吞掉。

## 路由表

| 方法 | 路径 | 作用 | 主要返回字段 |
| --- | --- | --- | --- |
| GET | `/studio/list` | 已冻结项 + 草稿 + 队列状态 | `items` `drafts` `priority` `batchMinutes` `root` `hostPid` |
| POST | `/studio/priority` | 设置批处理顺序（≤50 条） | `ok` `priority` |
| POST | `/studio/batch-minutes` | 批量 L3 时长上限（1–60 分钟） | `ok` `batchMinutes` |
| GET | `/studio/doctor` | 宿主兼容与安装自检（8 项，纯本地） | `ok` `hostVersion` `guard` `checks` `checkedAt` |
| POST | `/studio/draft` | 起草稿（不给完整答案时列出待补字段） | `draftId` `spec` `openQuestions` `recipeSuggestions` |
| POST | `/studio/update` | 按 `draftId` 打补丁并重新校验 | `ok` `draft` `hostCompatibility` |
| POST | `/studio/build` | 对已冻结的 slug 渲染插件包 | `ok` `dir` `specDir` `files` `check` `security` `installCommands` |
| POST | `/studio/freeze` | **恒拒绝**，见下 | `ok:false` `code` `message` |
| POST | `/studio/discard` | 丢弃草稿或已冻结项（须 `confirm:true`） | `ok` |
| GET / POST | `/studio/l3` | 读 / 启单插件 L3 安装验证 | `ok` `job` |
| GET / POST | `/studio/l3/batch` | 读 / 启批量 L3 | `ok` `batch` `alreadyRunning?` |

## 逐条说明

### `GET /studio/list`

```json
{
  "items": [
    {
      "slug": "issue-ref-tool",
      "kind": "tool",
      "recipe": "regex-tool",
      "state": "Packed",
      "createdAt": "2026-11-28T07:00:00.000Z",
      "dir": "<studioRoot>/issue-ref-tool/pkg",
      "l3Command": "node tools/l3.mjs <studioRoot>/issue-ref-tool/pkg --port 7900",
      "l3": { "status": "pass", "at": "2026-11-28T07:05:00.000Z", "verdict": "L3 PASS 7/7" }
    }
  ],
  "drafts": [
    {
      "draftId": "b2f1…",
      "slug": "issue-ref-tool",
      "kind": "tool",
      "recipe": "regex-tool",
      "createdAt": "…",
      "openQuestions": [{ "field": "output", "message": "这个工具返回什么？" }]
    }
  ],
  "priority": ["issue-ref-tool"],
  "batchMinutes": 10,
  "root": "<studioRoot>",
  "hostPid": 12345
}
```

`state` 三档：`SpecDraft`（草稿）、`SpecFrozen`（已冻结未打包）、`Packed`（已渲染）。
`l3.status` 只有 `pass` / `fail` / `unverified`——直接读磁盘上的 `l3-report.json`，没跑过就是 `unverified`，**不会伪造绿色**。

### `POST /studio/priority`

请求 `{ "slugs": ["a", "b"] }`；非数组 → `BAD_SLUGS`。空数组即清空。返回 `{ ok: true, priority }`（已按上限 50 截断）。

### `POST /studio/batch-minutes`

请求 `{ "minutes": 10 }`；越界或非数字 → `BAD_MINUTES`。返回实际生效的 `batchMinutes`（取整）。

### `GET /studio/doctor`

```json
{
  "ok": true,
  "hostVersion": "0.2.2-rc.3",
  "guard": { "status": "verified", "inSupportedRange": true },
  "checks": [
    { "id": "host-version", "ok": true, "detail": "0.2.2-rc.3 → verified" },
    { "id": "host-in-range", "ok": true, "detail": "在 >=0.2.2-rc.1 <0.3.0 内" }
  ],
  "checkedAt": "2026-11-28T15:10:00.000Z"
}
```

8 项固定检查（id 与代码逐字一致）：`host-version`、`host-in-range`、`manifest-main`、`manifest-types`、`bundle-patch`、`slot-catalog`、`state-dir`、`approval-service`。
最后一项在 CLI 环境为「无 approval 服务」的**通过态说明**，不是失败——冻结仍会 fail-closed。

### `POST /studio/draft`

请求：

```json
{ "intent": "把一段文本里的 #123 编号抽出来", "slug": "issue-ref-tool", "kind": "tool", "recipe": "regex-tool" }
```

`intent` 必填，其余可省。**这个路由只建骨架、不判对错**：它返回一份可编辑的 `spec`（`slug/kind/recipe/description/params/output/behavior/limits/reuse` 的初始形状）与 `openQuestions`，让面板先问用户缺什么。真正的校验发生在 `/studio/update`。

返回体就是草稿对象本身：`{ draftId, createdAt, state, spec, openQuestions, recipeSuggestions, codeSuggestions, hostCompatibility }`。

### `POST /studio/update`

请求 `{ "draftId": "b2f1…", "patch": { "description": "…", "governance": {…} } }`。

- 缺 `draftId` → `DRAFT_ID_REQUIRED`
- `draftId` 不存在 → `DRAFT_NOT_FOUND`；草稿已冻结 → `DRAFT_FROZEN`（不再抛裸 `ENOENT`）
- 其余：`spec` 浅合并后跑全量 `validateSpec`，返回 `{ ok, draft, hostCompatibility }`，把校验失败项写进 `draft.openQuestions`（`ok:false` 时也返回 `draft`，面板据此逐条提示）

### `POST /studio/build`

请求 `{ "slug": "issue-ref-tool", "dryRun": false }`。

- 找不到该 slug 的冻结快照 → `NOT_FROZEN`（提示回对话里 `studio_begin(freeze)`）
- `dryRun: true` → 只回 `{ ok, dryRun: true, spec }`，不写盘
- 正常构建 → 先渲染到 scratch 目录、跑自检、成功后才原子换入 `pkg/`；返回 `{ ok, dir, specDir, files[name…], backup, check, security, notes, installCommands[] }`

### `POST /studio/freeze` —— 恒拒绝

返回 `{ ok: false, code: "FREEZE_REQUIRES_TURN" }`。

原因在代码注释里写死了：冻结要过审批（`approval.request`），而审批需要一个**打开的对话轮次**和真实 agent，HTTP handler 永远没有这两样。冻结只能由模型在轮次内调 `studio_begin(freeze)` 完成。这是设计约束，不是待办。

### `POST /studio/discard`

- `{ "draftId": "…", "confirm": true }` 删草稿
- `{ "slug": "…", "confirm": true }` 删已冻结项
- 没带 `confirm: true` → `CONFIRM_REQUIRED`（两个分支文案相同，别指望用返回区分）

### `GET|POST /studio/l3`

- GET `?slug=…` → `{ ok, job }`，`job` 为 `null` 表示没跑过；缺 `slug` → `BAD_SLUG`
- POST `{ "slug": "…" }` → `{ ok, job }`；还没构建过 → `NOT_BUILT`；已在跑 → 返回同一个 job

`job` 形状：`{ state: "running" | "done", verdict, lines[] }`。轮询就用同一个 GET，不要另开接口。

### `GET|POST /studio/l3/batch`

- GET → `{ ok, batch }`，`batch` 为 `null` 表示没跑过
- POST `{ "slugs": ["a","b"], "timeoutSec": 600 }`：按序逐包跑；`timeoutSec` 上限 3600，缺省取面板的 `batchMinutes`
- 已有批次在跑 → `{ ok: true, batch, alreadyRunning: true }`，不会并起
- 没有可跑的包 → `NOTHING_TO_RUN`

`batch` 形状：`{ state: "running" | "done", total, done, skipped, items[] }`；超时后剩余项标 `skipped`，不会继续 spawn。

## 错误码速查

| code | 触发 |
| --- | --- |
| `BAD_JSON` | 请求体不是合法 JSON（HTTP 400） |
| `METHOD_NOT_ALLOWED` | 方法不符（HTTP 405） |
| `ROUTE_ERROR` | 处理函数抛异常（HTTP 500，附 `message`） |
| `DRAFT_ID_REQUIRED` | `update` 缺 `draftId` |
| `DRAFT_NOT_FOUND` | `update` 的 `draftId` 已不存在 |
| `DRAFT_FROZEN` | 对已冻结草稿 `update`：`spec.json` 是唯一真相，改规格需 discard 后重建 |
| `BAD_SLUGS` | `priority` 传的不是数组 |
| `BAD_MINUTES` | `batch-minutes` 超出 1–60 |
| `BAD_SLUG` | `l3` 缺 slug |
| `NOT_FROZEN` | `build` 时该 slug 没有冻结快照 |
| `NOT_BUILT` | `l3` 时该 slug 还没有 `pkg/` |
| `NOTHING_TO_RUN` | 批量 L3 没有待跑项 |
| `CONFIRM_REQUIRED` | `discard` 没带 `confirm: true` |
| `FREEZE_REQUIRES_TURN` | 调了 `/studio/freeze` |

规格校验类错误码（`SPEC_FIELD_MISSING` 等）由 `lib/spec.js` 产出，与 HTTP 层无关，逐条见 `lib/spec.js` 的 `KINDS` 与 gate 表。
