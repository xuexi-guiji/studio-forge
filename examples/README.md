# 示例规格（examples/）

三份**可直接跑通**的 `spec.json`，覆盖三种最常见的配方形态：正则抽取、文件读取、固定 argv 调用。

| 文件 | 配方 | 干什么 |
| --- | --- | --- |
| `specs/regex-tool.json` | `regex-tool` | 从文本里抽 `#123` 形式的 issue 编号 |
| `specs/file-tool.json` | `file-tool` | 在 `notes/` 根目录内读一个 Markdown 笔记 |
| `specs/shell-tool.json` | `shell-tool` | 用固定 argv 在 git 仓库里搜提交信息 |

## 怎么用

**方式一：命令行直接渲染（不需要宿主、不需要对话）**

```bash
node tools/build-spec.mjs examples/specs/regex-tool.json --host 0.2.2-rc.3 --root /tmp/out
```

产物在 `/tmp/out/issue-ref-tool/pkg`，命令末尾会打印 `installCommands`。

**方式二：贴进对话，让 model 走完整流程**

把 JSON 内容贴进去并说「按这个 spec 冻结并打包」。冻结必须经对话轮次（HTTP 路由故意不提供 `/studio/freeze`），这是审批要求，不是缺陷。

**方式三：照着改**

字段语义见 `docs/API.md` 的 `/studio/draft` 段与 `lib/spec.js` 的 gate 表；校验规则和你手写的 JSON 是同一套，`validateSpec` 不过就直接报 `fails`，不会静默补默认值。

## 这三份示例是被门禁校验的，不是装饰

`tools/doc-align.mjs` 的 **D22** 项会把 `examples/specs/*.json` 逐个喂给 `validateSpec`：

- 文件数量对不上 → 红
- 任何一份不合法 → 红

所以示例不会随着代码演进悄悄失效。
