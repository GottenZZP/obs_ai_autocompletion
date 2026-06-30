# Obsidian AI Autocomplete Plugin - Project Progress

> This file is the persistent project memory for Codex/agents.
> Before starting work in a new conversation, read this file first.
> After making product, design, or code changes, update this file before finishing.

## Project Summary

Build a lightweight AI autocomplete plugin for Obsidian.

The plugin predicts the next sentence or paragraph while the user writes Markdown notes. Suggestions appear as ghost text after the cursor. The user presses `Tab` to accept or `Esc` to dismiss.

The first version should focus only on inline autocomplete. Do not add chat, document rewrite, vault-wide retrieval, or a full AI writing assistant.

## Product Decisions

| Area | Decision |
| --- | --- |
| Primary audience | Chinese note-taking users |
| Primary language behavior | Prefer Chinese completions and preserve the note's existing tone |
| API target | OpenAI-compatible APIs |
| Provider presets | Ollama by default; DeepSeek also supported |
| Model selection | Fetch available models from the provider `/models` endpoint and select from a dropdown |
| Local model priority | Ollama first-class compatibility |
| Default Ollama base URL | `http://localhost:11434/v1` |
| Default plugin state | Disabled until the user explicitly enables it |
| Thinking models | Disable reasoning by default with provider-specific request fields; configurable in settings |
| Provider-specific thinking control | Ollama uses `reasoning_effort: "none"`; DeepSeek uses `thinking: { type: "disabled" }` |
| Prompt templates | Ship one default Chinese template; users can create, edit, rename, delete, and switch multiple templates |
| Prompt composition | The selected template supplies core writing instructions; length and Markdown context hints are appended dynamically |
| Middle-of-text completion | Optional and disabled by default; inserts ghost text between existing left and right context |
| Middle trigger modes | Configurable: after editing only (default), or after editing/cursor pause |
| Middle completion lengths | Separate phrase, sentence (default), and short-paragraph modes |
| Default completion length | One sentence |
| Configurable lengths | One sentence, short paragraph, longer paragraph |
| Code blocks | Disabled by default, configurable |
| Tables | Disabled by default or handled conservatively |
| Lists | Enabled by default |
| UX model | Low-interruption inline ghost text |
| Accept shortcut | `Tab`, only when a suggestion is visible |
| Dismiss shortcut | `Esc` |
| Non-goals for v0.1 | Chat sidebar, whole-vault RAG, rewrite commands, multi-candidate suggestions, telemetry |

## v0.1 Scope

### Must Have

- [x] Standard Obsidian plugin project scaffold.
- [x] Settings tab for OpenAI-compatible API configuration.
- [x] Ollama-compatible default API behavior.
- [x] Current-file context collection around the cursor.
- [x] Chinese-oriented prompt for restrained autocomplete.
- [x] Debounced automatic trigger after typing.
- [x] Request timeout and stale-result protection.
- [x] Abort or ignore previous requests when the user continues typing.
- [x] CodeMirror 6 ghost text rendering.
- [x] `Tab` accepts the active suggestion.
- [x] `Esc` dismisses the active suggestion.
- [x] `Tab` keeps Obsidian's default behavior when no suggestion is active.
- [x] Composition event handling for Chinese IME input.
- [x] Markdown context guards for frontmatter, code blocks, tables, lists, and quotes.
- [x] Status bar quick toggle.
- [x] Quiet failure behavior for slow or failed API requests.

### Should Have

- [x] Low-frequency notice when API requests fail repeatedly.
- [x] "Test connection" button in settings.
- [x] Configurable trigger delay.
- [x] Configurable max context length.
- [x] Configurable request timeout.
- [x] Configurable temperature.
- [x] Max tokens derived from completion length, with optional override.
- [x] Multiple editable prompt templates with one built-in default.
- [x] Optional middle-of-text completion with safe boundaries and independent length controls.

### Not Planned for v0.1

- [ ] Streaming completions.
- [ ] Vault-wide semantic retrieval.
- [ ] Multiple completion candidates.
- [ ] Provider template management.
- [ ] AI chat panel.
- [ ] Full document rewrite.
- [ ] Cloud sync or account system.
- [ ] Analytics or telemetry.

## Technical Design

### Proposed File Structure

```text
.
├── manifest.json
├── package.json
├── tsconfig.json
├── esbuild.config.mjs
├── styles.css
├── src
│   ├── main.ts
│   ├── settings.ts
│   ├── types.ts
│   ├── completion-engine.ts
│   ├── openai-compatible-client.ts
│   ├── ghost-text-extension.ts
│   ├── markdown-context.ts
│   ├── prompt-templates.ts
│   └── prompt.ts
└── docs
    └── PROJECT_PROGRESS.md
```

### Module Responsibilities

| Module | Responsibility |
| --- | --- |
| `main.ts` | Plugin lifecycle, settings load/save, editor extension registration, status bar, commands |
| `settings.ts` | Settings tab UI and validation |
| `types.ts` | Shared settings and state types |
| `completion-engine.ts` | Trigger rules, debounce, request lifecycle, cancellation, stale result protection |
| `openai-compatible-client.ts` | Chat completions request to OpenAI-compatible APIs, including Ollama |
| `ghost-text-extension.ts` | CodeMirror state, decoration widget, `Tab` and `Esc` handling |
| `markdown-context.ts` | Lightweight Markdown detection for frontmatter, code fences, tables, lists, and quotes |
| `prompt.ts` | Chinese autocomplete prompt construction and response cleanup |
| `prompt-templates.ts` | Built-in prompt template, template ids, and persisted-data normalization |

### Editor Integration

Use CodeMirror 6 editor extensions:

- Ghost text should be rendered with an inline decoration widget.
- The suggestion must not be inserted into the Markdown document until accepted.
- The active suggestion should track:
  - suggestion text
  - editor position
  - request id
  - document version or validation marker
- On `Tab`, insert only if the suggestion is still valid at the current cursor.
- On `Esc`, clear the active suggestion.
- When no suggestion is active, key handlers must return `false` so Obsidian keeps its default behavior.

### Request Lifecycle

Recommended state flow:

```text
idle -> scheduled -> requesting -> showing -> accepted
                              \-> stale
                              \-> dismissed
                              \-> failed
```

Rules:

- User input clears any visible suggestion.
- User input schedules a debounced request.
- New requests invalidate older request ids.
- Use `AbortController` where possible.
- Also check `requestId` on response, because aborted requests can still resolve in some environments.
- Ignore results if the cursor moved, document changed incompatibly, or editor changed.

### Trigger Rules

Allow autocomplete only when:

- Plugin is enabled.
- API settings are sufficiently configured.
- There is no selected text.
- The user is not in Chinese IME composition.
- Cursor is at line end, or only whitespace follows the cursor on the same line.
- There is enough preceding context.
- The current Markdown context is allowed by settings.

Disable by default when:

- Cursor is inside YAML frontmatter.
- Cursor is inside a fenced code block, unless enabled.
- Cursor appears to be in a Markdown table, unless enabled.
- User is typing internal links or tags in a way likely to produce bad suggestions.

### Context Strategy

v0.1 should use current-file context only.

Include:

- File path.
- Current heading chain, if easy to derive.
- Text before cursor, capped by `maxContextChars`.
- Small text after cursor, optional and capped.
- Markdown context flags such as list, quote, code block, table.

Do not include:

- Whole vault contents.
- Related-note retrieval.
- Attachments.

### Prompt Strategy

System prompt should be restrained:

```text
你是一个中文笔记自动补全引擎。
只输出应该插入到光标位置后的文本。
不要解释，不要寒暄，不要重复已有内容。
延续原文的语言、语气、格式和 Markdown 结构。
如果上下文不足或不适合补全，输出空字符串。
```

Completion length modes:

| Mode | Product Meaning | Initial Max Tokens |
| --- | --- | --- |
| `sentence` | One sentence | 80 |
| `paragraph` | Short paragraph | 200 |
| `long` | Longer paragraph | 450 |

Post-process responses:

- Trim whitespace that should not be inserted.
- Remove leading labels such as `补全：`.
- Remove surrounding quotes when the whole response is quoted.
- Remove Markdown code fences if the model wraps the answer.
- Drop output that repeats the immediate preceding text.
- Treat empty output as "no suggestion".

## Default Settings Draft

```ts
{
  enabled: false,
  provider: "ollama",
  baseUrl: "http://localhost:11434/v1",
  apiKey: "",
  model: "",
  completionLength: "sentence",
  enableMiddleCompletion: false,
  middleTriggerMode: "edit",
  middleCompletionLength: "sentence",
  triggerDelayMs: 800,
  maxContextChars: 3000,
  requestTimeoutMs: 12000,
  temperature: 0.3,
  maxTokensOverride: null,
  disableReasoning: true,
  promptTemplates: [{ id: "default-chinese-autocomplete", name: "默认中文补全", prompt: "..." }],
  activePromptTemplateId: "default-chinese-autocomplete",
  enableInCodeBlock: false,
  enableInTable: false,
  enableInList: true,
  hideOnBlur: true,
  showStatusBar: true
}
```

## Development Checklist

### Phase 1 - Project Scaffold

- [x] Create Obsidian plugin scaffold.
- [x] Add TypeScript build setup.
- [x] Add manifest metadata.
- [x] Add minimal plugin load/unload.
- [x] Verify build succeeds.

### Phase 2 - Settings and API Client

- [x] Define settings schema.
- [x] Implement settings tab.
- [x] Implement OpenAI-compatible client.
- [x] Support empty API key for Ollama.
- [x] Add request timeout.
- [x] Add basic response cleanup.
- [x] Add Ollama and DeepSeek provider presets.
- [x] Fetch provider models from `/models` and select via dropdown.

### Phase 3 - Editor State and Ghost Text

- [x] Register CodeMirror editor extension.
- [x] Implement ghost text decoration widget.
- [x] Store and clear active suggestion state.
- [x] Implement `Tab` accept.
- [x] Implement `Esc` dismiss.
- [x] Preserve default `Tab` behavior when no suggestion is active.

### Phase 4 - Completion Engine

- [x] Add debounce trigger.
- [x] Add trigger eligibility checks.
- [x] Add context collection.
- [x] Add request id stale protection.
- [x] Add abort handling.
- [x] Clear suggestions on input, cursor move, editor blur, and file switch.

### Phase 5 - Markdown and Chinese UX

- [x] Detect IME composition events.
- [x] Disable triggering during composition.
- [x] Detect YAML frontmatter.
- [x] Detect fenced code blocks.
- [x] Detect Markdown tables.
- [x] Detect lists and quote blocks.
- [x] Preserve list/quote formatting in prompt.

### Phase 6 - Polish and Verification

- [x] Add status bar toggle.
- [x] Add low-frequency error notice behavior.
- [x] Add settings validation hints.
- [x] Test with Ollama locally.
- [x] Test with Chinese paragraph writing inside Obsidian.
- [ ] Test `Tab`, `Esc`, cursor move, file switch, slow API, failed API.
- [x] Test DeepSeek connection with provider-specific thinking disabled.
- [x] Document setup and usage in `README.md`.

## Current Status

| Date | Status |
| --- | --- |
| 2026-06-30 | Product scope agreed. Technical direction agreed. Progress tracking file created. No code implemented yet. |
| 2026-06-30 | v0.1 implementation completed and production build passed. Runtime testing inside Obsidian and live Ollama testing remain. |
| 2026-06-30 | Verified Ollama `qwen3.5:0.8b-mlx` through `/v1/chat/completions`. Added configurable reasoning suppression after confirming `reasoning_effort: "none"` returns Chinese completion text. Obsidian editor interaction and paragraph-writing tests remain. |
| 2026-06-30 | Installed the current build into `/Users/gottenzzp/Documents/Obsidian Vault/.obsidian/plugins/ai-autocomplete` and verified all three deployed files by checksum. |
| 2026-06-30 | Runtime-tested in Obsidian 1.12.7 with Ollama `qwen3.5:0.8b-mlx`: automatic end-of-line completion rendered as ghost text, `Esc` dismissed it, and `Tab` accepted it. |
| 2026-06-30 | Added Ollama/DeepSeek provider presets and API-backed model selection. Verified Ollama `/v1/models` returns the installed `qwen3.5:0.8b-mlx` model. |
| 2026-06-30 | Reloaded the provider/model-discovery build in Obsidian, confirmed the new settings render, and deployed the explicit model-selection behavior to the active Vault. |
| 2026-06-30 | Fixed DeepSeek connection failure caused by sending Ollama's unsupported `reasoning_effort: "none"`; DeepSeek now receives `thinking.type=disabled`. |
| 2026-06-30 | Confirmed the updated DeepSeek preset and model connection work in Obsidian with the user's configured API. v0.1 feature scope is complete; release-hardening tests remain. |
| 2026-06-30 | Added editable multi-template prompt settings with a built-in Chinese default and backward-compatible settings migration. Production build passed, the build was deployed, and the settings UI was verified in Obsidian without losing the existing DeepSeek configuration. |
| 2026-06-30 | Implemented optional middle-of-text completion with two trigger modes, safe Chinese/Markdown boundaries, independent length controls, right-context deduplication, and stricter ghost-text acceptance validation. Production build and focused prompt tests passed; the build was deployed and its default settings were verified in Obsidian 1.12.7. |

## Open Questions

- Plugin id is `ai-autocomplete` and the display name is provisionally `AI Autocomplete`.
- npm is the selected package manager.
- The settings tab includes a connection test button.
- Table autocomplete exists as an opt-in setting and is disabled by default.
- Codex's filesystem sandbox cannot access the host loopback port. Ollama checks must run with approved host access.

## Working Agreement for Future Agents

1. Read this file before making changes.
2. Keep v0.1 scoped to lightweight inline autocomplete.
3. Do not add chat, RAG, rewrite commands, telemetry, or unrelated features unless the user explicitly changes scope.
4. Prefer stable editor behavior over feature breadth.
5. Update this file whenever:
   - A product decision changes.
   - A new module is added.
   - A checklist item is completed.
   - A known issue or blocker is discovered.
   - A meaningful test result is obtained.
6. Final responses should mention any progress-file updates.

## Changelog

### 2026-06-30

- Created persistent project progress file.
- Captured product decisions for Chinese-first, Ollama-compatible, lightweight Obsidian autocomplete.
- Captured v0.1 scope, technical design, default settings, and development checklist.
- Implemented the Obsidian plugin scaffold and TypeScript/esbuild configuration.
- Implemented settings, OpenAI-compatible requests through Obsidian `requestUrl`, and Ollama defaults.
- Implemented Chinese prompt construction, response cleanup, Markdown context guards, debounce, timeout, and stale-request protection.
- Implemented CodeMirror 6 ghost text with `Tab` accept and `Esc` dismiss.
- Added status bar controls, connection testing, README documentation, and npm lockfile.
- Verified `npm run build` and `npm audit --omit=dev`.
- Confirmed local Ollama model `qwen3.5:0.8b-mlx` and verified its OpenAI-compatible chat-completions endpoint.
- Found that this thinking model returned empty `content` when limited tokens were consumed by `reasoning`; added configurable `reasoning_effort: "none"` support and strengthened connection-test validation.
- Corrected the new-install default to disabled, matching the agreed product requirement.
- Installed `main.js`, `manifest.json`, and `styles.css` into the active Obsidian test vault and verified the copied files match the build outputs.
- Verified the full editor path in Obsidian 1.12.7: typing at the end of a line triggered a live Ollama request, rendered Chinese ghost text, dismissed with `Esc`, and inserted with `Tab`.
- Added provider presets for Ollama and DeepSeek, automatic Base URL switching, and dropdown model selection backed by `GET /models`.
- Verified model discovery against the local Ollama OpenAI-compatible endpoint. DeepSeek live verification was pending at that stage.
- Fixed provider-specific thinking controls after DeepSeek rejected `reasoning_effort: "none"`; the DeepSeek request body now follows its documented `thinking.type=disabled` format.
- Confirmed the DeepSeek connection succeeds in Obsidian after the provider-specific request fix.
- Added persisted prompt templates, active-template selection, template creation/renaming/editing/deletion, and restore-default behavior.
- Moved the built-in Chinese prompt into a reusable default template while retaining dynamic completion-length and Markdown-context instructions.
- Deployed and plugin-reloaded the prompt-template build in Obsidian 1.12.7; verified the default template editor and management controls render correctly while existing provider settings remain intact.
- Added middle-of-text completion settings, context-aware bridge prompting, independent token budgets, single-line/paragraph constraints, and right-context overlap removal.
- Added line-suffix snapshots so a middle suggestion can only be accepted while both sides of the insertion point remain unchanged.
- Plugin-reloaded the deployed build and verified the middle-completion toggle defaults off, trigger mode defaults to edit-only, and middle length defaults to one sentence without losing existing provider or prompt-template settings.

## Next Milestone - v0.1 Release Hardening

1. Complete a repeatable Obsidian manual test matrix covering `Tab`, `Esc`, cursor movement, file switching, slow responses, failed requests, Chinese IME, lists, code blocks, and tables.
2. Add focused automated tests for prompt cleanup, Markdown context detection, trigger eligibility, stale-request handling, and provider-specific API request bodies.
3. Prepare the v0.1 release artifacts and installation notes (`main.js`, `manifest.json`, `styles.css`) after all release-blocking tests pass.
