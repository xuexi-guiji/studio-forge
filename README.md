# studio-forge（DSH 元插件）

在 DeepSeek Harness（DSH）里用自然语言描述需求，生成一个可安装的 DSH 插件 bundle：支持 tool / command / event / service / UI 槽位，带静态检查、冻结、打包留证与自检。

许可证 **MIT**，与宿主 DSH（`@deepseek-ai/dsh-root`，MIT）保持一致，见 [LICENSE](LICENSE)。这是「技术用户可装」的版本，**不是对外 GA 声明**：多宿主全量矩阵尚未覆盖；真实模型回合已在 Web 宿主 + 审批通道验证通过。

## 安装

需要宿主 `dsh >= 0.2.2-rc.1 < 0.3.0`（完整验证版本 `0.2.2-rc.3`）。

**方式一：Release 资产（`releases/download/v<版本>/studio-forge-<版本>.tgz`，以 Release 页显示的版本为准），拿到 tarball 后本地装：**

```bash
dsh plugin --profile <你的 profile> add file:/绝对路径/studio-forge-<版本>.tgz
```

本包未发布到 npm（`package.json` 里的 `"private": true` 是有意的），请用上面的 tarball 方式安装。

`add` 会自动把 `studio-forge` 写进该 profile 的 `dsh.profile.bundles`，不需要手改 bundles。装完重启 `dsh`，进入 设置 → Studio，应看到绿色「自检通过」条；红色会点名具体异常项。

卸载：

```bash
dsh plugin --profile <你的 profile> remove studio-forge
```

## 校验

发布包 60 件（含 `LICENSE`、`docs/`、`examples/`）。校验以 Release 里同批上传的 sidecar 为准（同一份资产算出的哈希，不随本文档改动而失效）：

```bash
sha256sum -c studio-forge-<版本>.tgz.sha256
```

tarball 不是字节可复现（mtime 会进 tar），sha 只对发布目录/Release 里那一份有效。

## 升级

本仓带 `tools/upgrade.mjs`：读 `index.json` → 校验 sha256 → `remove` → `add`。

```bash
node tools/upgrade.mjs --profile <profile> --dist <发布目录>     # 有 index.json 的目录
node tools/upgrade.mjs --profile <profile> --tgz <下载到的 tgz>  # 不走 index
```

## 自检

```bash
node tools/doctor.mjs     # CLI 深检：宿主/manifest/槽位/状态目录/审批/包体；需 dsh 在 PATH 或设 DSH_BIN
node tests/run.mjs        # 105 项单测，Node >= 22
```

## 现状

- 生成能力与门禁在 `0.2.2-rc.3` 上完整验证过；发布包另做过 36 项真机端到端验收（安装/启动/自检/L3/L2/升级/卸载回滚，rc.3 起含数字边界门），并补过一轮真实模型回合：模型自建草稿 → 九门修正 → 审批放行 freeze → build → 装入新 profile 后由模型自己调用生成的工具。
- `freeze` 必须在打开的对话轮次里经审批通道放行；headless / CLI 没有审批应答器，会按 fail-closed 返回 `APPROVAL_UNAVAILABLE`，这是设计行为，不是缺陷。
- 审批卡出现在对话里，`拒绝` → `APPROVAL_REJECTED`（零落盘）、`允许一次` → `allowed-once`（写 spec）两条分支都已真机点击验证。审批「由谁放行」取决于宿主审批应答者（UI 人工 / ACP 机器决策 / 复用策略），本插件只承诺「结局必须是 `allowed-once` 才继续」，不承诺「每次都必须人工点」。
- 未在 `0.2.2-rc.3` 之外的其他宿主上做全量验证（`rc.1` / `rc.2` 只有部分对照），`0.2.3` 尚不存在。
- `0.2.2-rc.1` 的已知 P2（`regex-tool` 描述可写「去重/升序」而模板只做匹配拼接）已改为**门禁内检查**：`studio_check` 的 `L1_DESC_CLAIMS` 会比对描述（含 `output.description`）承诺与产物实现证据，承诺无实现即 FAIL；「不去重、不排序」这类否定表述不算承诺。构建期与对 `<slug>/pkg` 单独复查用的是同一份 `spec.json`，不会一处红一处绿。
- `0.2.2-rc.3` 再补三条：`regex-tool` 的数字量词必须有右边界（`#(\d{1,6})(?!\d)`），否则冻结就被拒，避免 `#1234567` 被截成 `123456`；描述承诺「返回数组」而实现只 `join` 成字符串会被 `L1_DESC_CLAIMS` 判 FAIL；老产物若描述写「原样返回」但正则缺边界，`L1_PATTERN_TRUNCATION` 会拦下。仍非 GA。
- `tools/l3.mjs` 的 boot 预算默认 60s（`--timeout` 可调）。冷机启动 40s 以上是常态，25s 这类偏小值会把「慢」误报成「启动失败」。`l3-report.json` 写在 bundle 目录内是刻意设计（宿主据此发布 `l3.status`），它不属于发布包内容。

## 仓库结构与文档口径

- 仓库树 = Release 包内容（60 件）+ 仓库补充项（`tests/`、ESLint/Prettier/EditorConfig 配置、`package-lock.json`、CI 流水线）。
- 部分文档与开发脚本沿用维护者本地工作区布局：`30-发布版本/`（发布产物目录）、`20-测试验证/`（宿主与验证证据）、`00-开发文档/`（设计与错误清单）。这些目录**不在本仓库内**，文档里出现的相对路径是记录上下文，不是可点击链接。
- `tools/` 下有两类东西：产品/可复用工具（`check` / `doctor` / `upgrade` / `bench` / `build-spec` / `security-scan` / `doc-align` / `audit_plugin.py`）与内部 QA 脚本（`*-probe.mjs`、`*-matrix.mjs`、`evidence-backfill-*.mjs`、`l3/l3e/l4-ui` 等）。后者按上面的内部布局写死路径，仅供维护者复跑，干净克隆里跑不起来，不是用户路径。
- `tools/doc-align.mjs` 的 22 项里有 4 项读取内部设计文档，公开仓库只跑得通其余 18 项，因此未放进 CI；`npm run verify` 里的 `doctor` 需要真实 DSH 宿主，同样不放进 CI。
