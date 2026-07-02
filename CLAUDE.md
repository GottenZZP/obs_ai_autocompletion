# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An Obsidian plugin (`id: ai-autocomplete`) that shows Chinese-first AI ghost-text completions in the editor. It predicts text after the cursor (and optionally mid-line) via an OpenAI-compatible API and renders it as inline grey text. User-facing strings and docs are Chinese; code identifiers are English.

## Commands

```bash
npm install
npm run dev      # esbuild watch -> main.js (inline sourcemap)
npm run build    # tsc -noEmit type-check, then production esbuild bundle
```

There is no test suite, linter, or CI. `npm run build` (which runs `tsc -noEmit -skipLibCheck`) is the only verification gate — run it after changes. `tsconfig.json` enables strict mode plus `noUnusedLocals`/`noImplicitReturns`, so unused locals and missing returns fail the type-check.

To test in Obsidian, copy `main.js`, `manifest.json`, `styles.css` into a vault's `.obsidian/plugins/ai-autocomplete/` and reload. `main.js` is a committed build artifact (despite being in `.gitignore`).

## Architecture

The data flow is: **CodeMirror editor events → CompletionEngine (debounce + eligibility + lifecycle) → OpenAICompatibleClient (HTTP/SSE) → prompt cleanup → ghost-text StateField (render)**. Accept/dismiss/regenerate shortcuts feed back into the engine.

- **`main.ts`** — Plugin entry. Owns `AutocompleteSettings` (load/save/defaults), the status bar toggle, and the `CompletionEngine`. Registers the CodeMirror extension plus two *additional* keyboard-shortcut capture paths (a capturing `document` keydown listener and an Obsidian `Scope`) so configured shortcuts win over Obsidian's focus/tab navigation before CodeMirror sees them. All three paths route through `handleConfiguredShortcut`.

- **`completion-engine.ts`** — The core state machine, implements `GhostTextHandlers`. Handles debounce (`triggerDelayMs`), request cancellation via `AbortController`, a monotonic `requestId` to discard stale responses, and IME composition guarding (`composingViews`). Three request shapes via `requestOnce` / `requestStreaming` / `requestCandidates`: when `enableMultiCandidate` is on it fires `candidateCount` concurrent requests at a spread of temperatures (`candidateTemperatures`, for diversity since a single low temp would yield near-identical results), then `dedupeAndRank` collapses duplicates and lightly reorders; multi-candidate forces non-streaming. `getEligibleContext` is the gatekeeper: it rejects empty/short context, frontmatter, and (per settings) code blocks / tables / lists, incomplete Markdown tokens, and unsafe mid-word boundaries. `isContextStillValid` re-checks the cursor/line hasn't moved before showing a result.

- **`ghost-text-extension.ts`** — CodeMirror integration. A `StateField` (`ghostTextField`) holds the current suggestion (`candidates[]` + `activeIndex`) and renders the active candidate as a `WidgetType` decoration, with a `‹i/n›` counter widget when more than one candidate exists; any doc change clears it. `cycleCandidateEffect` moves `activeIndex` (wrapping) without touching the document, so cycling is instant and local. Exposes `showGhostSuggestion`/`clearGhostSuggestion`/`activeCandidate`. `handleConfiguredShortcut` maps key events to accept/dismiss/regenerate/next-candidate/prev-candidate. Accepting inserts `activeCandidate(suggestion)` after re-verifying cursor + line prefix/suffix match the suggestion's snapshot (dispatched with `input.complete` user event so the engine doesn't re-trigger).

- **`markdown-context.ts`** — Pure functions that inspect `EditorState` around the cursor to produce `MarkdownContext` (before/after text windows, ancestor `headingChain`, full-document `outline`, `frontmatter` block, `styleSamples` — complete prose paragraphs sampled from before the context window — and `inFrontmatter`/`inCodeBlock`/`inTable`/`inList`/`inQuote` flags). No editor mutation.

- **`prompt.ts` + `prompt-templates.ts`** — `buildMessages` assembles system+user chat messages from the active prompt template, length instruction, and format hints. `buildContextPreamble` renders the note outline / frontmatter / author style-samples (toggled by `enableOutlineContext` / `enableStyleSamples`) and is shared by both completion modes. `buildFimPrompt` produces the raw `{prefix, suffix}` for FIM mode, injecting the preamble as a leading HTML comment so it conditions the model without entering the note. `cleanCompletion` post-processes model output (strips code fences, HTML-comment fragments, quotes, prefixes; de-duplicates overlap with surrounding text — critical for mid-line completion). `getMaxTokens` maps completion-length settings to token budgets. Prompt templates are user-editable and persisted in settings.

- **`openai-compatible-client.ts`** — HTTP layer. Two request shapes: **chat** (`complete`/`completeStreaming` → `chat/completions`, message array) and **FIM** (`completeFim`/`completeFimStreaming` → `completions`, `prompt`+`suffix`), selected by `settings.completionMode`. `getFimBaseUrl` rewrites the DeepSeek base to the `/beta` path FIM requires. Non-streaming uses Obsidian's `requestUrl` to bypass CORS; streaming is centralized in the private `streamCompletion` (chat vs FIM differ only by a `DeltaExtractor` — `delta.content` vs `text`), which on desktop uses Node `http`/`https` directly and falls back to `fetch` streaming elsewhere. `listModels` powers the model dropdown. `disableReasoning` (chat only) sends `thinking:{type:"disabled"}` for DeepSeek vs `reasoning_effort:"none"` otherwise.

- **`sse-decoder.ts`** — Incremental Server-Sent Events frame parser used by both streaming transports.

- **`settings.ts`** — The settings tab UI (largest file). Provider presets, model fetching, prompt-template CRUD, shortcut recording (via `shortcuts.ts`).

- **`shortcuts.ts`** — Keyboard shortcut serialization (`eventToShortcut`/`matchesShortcut`), `Mod` normalization, conflict detection, macOS display names.

- **`types.ts`** — All shared interfaces. `AutocompleteSettings` is the single settings shape; `GhostTextHandlers` is the engine↔extension contract.

## Conventions & gotchas

- **Mid-line ("middle") completion** is a distinct mode (`isMiddleCompletion`) with its own length settings, trigger mode (`edit` vs `cursor` pause), boundary safety checks, and overlap-removal logic. When touching completion behavior, check whether the change should apply to both end-of-line and middle modes.
- **Settings migration**: `loadSettings` merges stored data over `DEFAULT_SETTINGS` and re-validates `promptTemplates`/`activePromptTemplateId`. Add new settings with a default in `DEFAULT_SETTINGS` (in `main.ts`) and the field in `AutocompleteSettings` (in `types.ts`).
- Editor extensions are bundled as `external` (see `esbuild.config.mjs`) — `@codemirror/*` and `obsidian` are provided by the host, never bundled.
- Roadmap and design notes live in `docs/PROJECT_PROGRESS.md`.
