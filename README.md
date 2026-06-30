# AI Autocomplete for Obsidian

一个面向中文笔记的轻量 AI 自动补全插件。

插件会根据光标前的当前笔记内容预测后续文本，并以灰色 ghost text 显示：

- 按 `Tab` 采纳建议。
- 按 `Esc` 取消建议。
- 没有建议时，`Tab` 保持 Obsidian 原有行为。

## 当前功能

- OpenAI-compatible API。
- Ollama 和 DeepSeek 服务商预设。
- 通过 API 获取模型列表并下拉选择。
- 可创建、编辑、重命名、删除并切换多套提示词模板。
- 内置一套面向中文笔记的默认补全提示词。
- 一句话、一小段、较长段落三种补全长度。
- 可选的文本中间自动补全，支持编辑后触发或光标停顿触发。
- 中间补全可独立选择短语、一句话或一小段，默认关闭。
- 中文输入法 composition 保护。
- 请求防抖、超时和过期结果保护。
- 默认禁用代码块和 Markdown 表格补全。
- 列表和引用上下文提示。
- 状态栏快速开关。

## 开发

```bash
npm install
npm run build
```

开发监听构建：

```bash
npm run dev
```

构建产物为项目根目录下的 `main.js`。在 Obsidian vault 中创建：

```text
.obsidian/plugins/ai-autocomplete/
```

将以下文件放入该目录：

```text
main.js
manifest.json
styles.css
```

然后在 Obsidian 的第三方插件设置中启用 `AI Autocomplete`。

## Ollama 配置

默认 Base URL：

```text
http://localhost:11434/v1
```

API Key 通常可以留空。点击“获取模型”后，从下拉列表选择本机已安装模型。

示例：

```text
qwen3.5:0.8b-mlx
```

插件通过 Obsidian 的无 CORS 请求接口调用本地服务。

## DeepSeek 配置

在“服务商预设”中选择 `DeepSeek`，插件会自动设置：

```text
https://api.deepseek.com
```

填写 DeepSeek API Key 后点击“获取模型”，再从接口返回的模型列表中选择。
启用“关闭模型推理”时，插件会按 DeepSeek 协议发送
`thinking: { "type": "disabled" }`。

对于 Qwen 3.5 等思考模型，建议保持“关闭模型推理”开启。插件会向
OpenAI-compatible 接口发送 `reasoning_effort: "none"`，避免短补全的 token
预算全部消耗在推理内容中。如果其他兼容服务不支持该参数，可以关闭此选项。

## 提示词模板

设置页内置“默认中文补全”模板。可以直接修改它，也可以点击“新建”复制当前模板，建立适合不同写作场景的多套提示词，并通过下拉菜单切换当前模板。

模板负责角色、语气和续写要求。补全长度以及列表、引用、代码块等 Markdown 格式约束会由插件根据当前设置和光标位置自动追加。删除模板时至少会保留一套模板；“恢复默认”会将当前模板内容重置为内置中文提示词。

## 文本中间补全

开启“文本中间补全”后，当同一行光标右侧仍有已有文本时，插件会结合光标前后文生成应插入在中间的内容。建议仍以 ghost text 显示，按 `Tab` 插入，按 `Esc` 取消。

- “仅编辑后触发”只在中间输入或删除内容后请求，默认使用该模式。
- “编辑或光标停顿触发”也会在移动光标并停顿后请求。
- 中文字符之间、空白和标点边界可以触发；英文单词内部及未完成的 Markdown 链接、标签和行内代码会被跳过。
- 短语和一句话建议会保持单行；一小段最多保留一个段落。

## 使用限制

v0.1 只使用当前文件的局部上下文，不会检索整个 vault。当前版本不包含聊天、全文改写、RAG、多候选建议或遥测。

项目进度和后续工作记录在 [`docs/PROJECT_PROGRESS.md`](docs/PROJECT_PROGRESS.md)。
