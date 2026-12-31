import type { App } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { clearGhostSuggestion, showGhostSuggestion } from "./ghost-text-extension";
import { getEditSuggestion } from "./edit-propagation";
import { EditPropagationEngine } from "./edit-propagation-engine";
import { analyzeMarkdownContext } from "./markdown-context";
import { OpenAICompatibleClient } from "./openai-compatible-client";
import {
  buildFimPrompt,
  buildMessages,
  cleanCompletion,
  getMaxTokens
} from "./prompt";
import type {
  AutocompleteSettings,
  CompletionRequestContext,
  DocEditInfo,
  EngineStatus,
  GhostTextHandlers
} from "./types";

type StatusCallback = (status: EngineStatus, message?: string) => void;
type TriggerReason = "edit" | "cursor";

export class CompletionEngine implements GhostTextHandlers {
  private readonly client = new OpenAICompatibleClient();
  private readonly composingViews = new WeakSet<EditorView>();
  private readonly propagation: EditPropagationEngine;
  private timer: number | null = null;
  private controller: AbortController | null = null;
  private requestId = 0;
  private activeView: EditorView | null = null;

  constructor(
    private readonly app: App,
    private readonly getSettings: () => AutocompleteSettings,
    private readonly onStatus: StatusCallback
  ) {
    this.propagation = new EditPropagationEngine(getSettings, (view) =>
      this.composingViews.has(view)
    );
  }

  onDocEdit(view: EditorView, edit: DocEditInfo): void {
    this.propagation.handleEdit(view, edit);
  }

  onViewUpdate(
    view: EditorView,
    docChanged: boolean,
    selectionChanged: boolean,
    accepted: boolean
  ): void {
    this.activeView = view;

    if (!docChanged && !selectionChanged) {
      return;
    }

    clearGhostSuggestion(view);
    this.cancelPending();

    if (!accepted) {
      this.schedule(view, docChanged ? "edit" : "cursor");
    }
  }

  onCompositionStart(view: EditorView): void {
    this.activeView = view;
    this.composingViews.add(view);
    clearGhostSuggestion(view);
    this.cancelPending();
  }

  onRefreshSuggestion(view: EditorView): void {
    this.activeView = view;
    clearGhostSuggestion(view);
    this.cancelPending();

    if (!this.getSettings().enabled || this.composingViews.has(view)) {
      return;
    }

    void this.requestCompletion(view, "edit");
  }

  onDismissSuggestion(view: EditorView): void {
    this.activeView = view;
    clearGhostSuggestion(view);
    // Also abort the request: when streaming, the next chunk would otherwise
    // bring the dismissed suggestion back.
    this.cancelPending();
  }

  onCompositionEnd(view: EditorView): void {
    this.activeView = view;
    this.composingViews.delete(view);
    this.cancelPending();
    this.schedule(view, "edit");
  }

  onBlur(view: EditorView): void {
    this.activeView = view;
    if (!this.getSettings().hideOnBlur) {
      return;
    }

    clearGhostSuggestion(view);
    this.cancelPending();
  }

  dispose(): void {
    this.reset();
    this.propagation.dispose();
  }

  reset(): void {
    if (this.activeView) {
      clearGhostSuggestion(this.activeView);
    }
    this.cancelPending();
    this.propagation.reset();
    this.activeView = null;
  }

  private schedule(view: EditorView, reason: TriggerReason): void {
    this.activeView = view;
    const settings = this.getSettings();
    if (
      !settings.enabled ||
      this.composingViews.has(view) ||
      getEditSuggestion(view.state)
    ) {
      // Don't compete with a visible edit-propagation suggestion for Tab.
      return;
    }

    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.requestCompletion(view, reason);
    }, settings.triggerDelayMs);
  }

  private async requestCompletion(
    view: EditorView,
    reason: TriggerReason
  ): Promise<void> {
    const settings = this.getSettings();
    const context = this.getEligibleContext(view, settings, reason);
    if (!context) {
      this.onStatus("idle");
      return;
    }

    const requestId = ++this.requestId;
    const controller = new AbortController();
    this.controller = controller;
    let timedOut = false;
    let failed = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, settings.requestTimeoutMs);

    this.onStatus("requesting");

    try {
      const middleLength = context.isMiddleCompletion
        ? settings.middleCompletionLength
        : undefined;
      const maxTokens = getMaxTokens(settings, middleLength);

      const isStale = (): boolean =>
        requestId !== this.requestId ||
        controller.signal.aborted ||
        !this.isContextStillValid(view, context);

      const showCandidates = (rawList: string[]): void => {
        if (isStale()) {
          return;
        }

        const candidates = dedupeAndRank(
          rawList
            .map((raw) =>
              cleanCompletion(raw, context.before, context.after, middleLength)
            )
            .filter(Boolean),
          context.after
        );
        if (candidates.length === 0) {
          clearGhostSuggestion(view);
          return;
        }

        showGhostSuggestion(view, {
          candidates,
          activeIndex: 0,
          from: context.cursor,
          requestId,
          linePrefix: context.linePrefix,
          lineSuffix: context.currentLine.slice(context.linePrefix.length)
        });
      };

      let rawList: string[];
      if (settings.enableMultiCandidate) {
        rawList = await this.requestCandidates(
          settings,
          context,
          controller.signal,
          maxTokens
        );
      } else if (settings.enableStreaming) {
        const raw = await this.requestStreaming(
          settings,
          context,
          controller.signal,
          (partial) => showCandidates([partial]),
          maxTokens
        );
        rawList = [raw];
      } else {
        rawList = [
          await this.requestOnce(
            settings,
            context,
            controller.signal,
            maxTokens,
            settings.temperature
          )
        ];
      }

      if (timedOut) {
        // Multi-candidate requests settle instead of rejecting on abort.
        throw createTimeoutError(settings.requestTimeoutMs);
      }
      if (isStale()) {
        return;
      }

      showCandidates(rawList);
      this.onStatus("idle");
    } catch (error) {
      if (timedOut) {
        // Keep any partially streamed text: it is still usable. A newer
        // request owns the status once this one has been superseded.
        if (requestId === this.requestId) {
          failed = true;
          this.onStatus(
            "error",
            createTimeoutError(settings.requestTimeoutMs).message
          );
        }
      } else if (!isAbortError(error)) {
        if (requestId === this.requestId) {
          failed = true;
          clearGhostSuggestion(view);
        }
        const message =
          error instanceof Error ? error.message : "AI 自动补全请求失败";
        this.onStatus("error", message);
      }
    } finally {
      window.clearTimeout(timeout);
      if (this.controller === controller) {
        this.controller = null;
      }
      if (requestId === this.requestId && !failed) {
        this.onStatus("idle");
      }
    }
  }

  private async requestCandidates(
    settings: AutocompleteSettings,
    context: CompletionRequestContext,
    signal: AbortSignal,
    maxTokens: number
  ): Promise<string[]> {
    const temperatures = candidateTemperatures(
      settings.temperature,
      settings.candidateCount
    );
    const settled = await Promise.allSettled(
      temperatures.map((temperature) =>
        this.requestOnce(settings, context, signal, maxTokens, temperature)
      )
    );

    const rawList: string[] = [];
    let firstError: unknown = null;
    for (const result of settled) {
      if (result.status === "fulfilled") {
        if (result.value.trim()) {
          rawList.push(result.value);
        }
      } else if (!isAbortError(result.reason)) {
        firstError = firstError ?? result.reason;
      }
    }

    if (rawList.length === 0 && firstError && !signal.aborted) {
      throw firstError;
    }

    return rawList;
  }

  private requestStreaming(
    settings: AutocompleteSettings,
    context: CompletionRequestContext,
    signal: AbortSignal,
    onUpdate: (content: string) => void,
    maxTokens: number
  ): Promise<string> {
    if (settings.completionMode === "fim") {
      const { prefix, suffix } = buildFimPrompt(context, settings);
      return this.client.completeFimStreaming(
        settings,
        prefix,
        suffix,
        signal,
        onUpdate,
        maxTokens
      );
    }

    return this.client.completeStreaming(
      settings,
      buildMessages(context, settings),
      signal,
      onUpdate,
      maxTokens
    );
  }

  private requestOnce(
    settings: AutocompleteSettings,
    context: CompletionRequestContext,
    signal: AbortSignal,
    maxTokens: number,
    temperature: number
  ): Promise<string> {
    if (settings.completionMode === "fim") {
      const { prefix, suffix } = buildFimPrompt(context, settings);
      return this.client.completeFim(
        settings,
        prefix,
        suffix,
        signal,
        maxTokens,
        temperature
      );
    }

    return this.client.complete(
      settings,
      buildMessages(context, settings),
      signal,
      maxTokens,
      temperature
    );
  }

  private getEligibleContext(
    view: EditorView,
    settings: AutocompleteSettings,
    reason: TriggerReason
  ): CompletionRequestContext | null {
    if (
      !settings.enabled ||
      !settings.baseUrl.trim() ||
      !settings.model.trim() ||
      !view.hasFocus ||
      this.composingViews.has(view)
    ) {
      return null;
    }

    const selection = view.state.selection.main;
    if (!selection.empty) {
      return null;
    }

    const cursor = selection.head;
    const line = view.state.doc.lineAt(cursor);
    const lineSuffix = view.state.sliceDoc(cursor, line.to);
    const isMiddleCompletion = Boolean(lineSuffix.trim());
    if (
      isMiddleCompletion &&
      (!settings.enableMiddleCompletion ||
        (reason === "cursor" && settings.middleTriggerMode === "edit") ||
        !isSafeMiddleBoundary(
          view.state.sliceDoc(line.from, cursor),
          lineSuffix
        ))
    ) {
      return null;
    }

    const context = analyzeMarkdownContext(
      view.state,
      cursor,
      settings.maxContextChars
    );

    if (
      context.before.trim().length < 10 ||
      context.inFrontmatter ||
      (context.inCodeBlock && !settings.enableInCodeBlock) ||
      (context.inTable && !settings.enableInTable) ||
      (context.inList && !settings.enableInList) ||
      isLikelyIncompleteMarkdownToken(context.linePrefix)
    ) {
      return null;
    }

    return {
      ...context,
      filePath: this.app.workspace.getActiveFile()?.path ?? "",
      cursor,
      isMiddleCompletion
    };
  }

  private isContextStillValid(
    view: EditorView,
    context: CompletionRequestContext
  ): boolean {
    const selection = view.state.selection.main;
    if (!selection.empty || selection.head !== context.cursor) {
      return false;
    }

    const line = view.state.doc.lineAt(selection.head);
    return (
      view.state.sliceDoc(line.from, selection.head) === context.linePrefix &&
      view.state.sliceDoc(selection.head, line.to) ===
        context.currentLine.slice(context.linePrefix.length)
    );
  }

  private cancelPending(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }

    this.requestId += 1;
    this.onStatus("idle");
  }
}

function candidateTemperatures(base: number, count: number): number[] {
  if (count <= 1) {
    return [base];
  }

  // Spread temperatures so concurrent candidates diverge even when the base
  // value is low (otherwise every candidate would be near-identical).
  const start = Math.max(0.2, base);
  const end = Math.min(1, start + 0.6);
  const step = (end - start) / (count - 1);
  return Array.from({ length: count }, (_, index) =>
    Math.round((start + step * index) * 100) / 100
  );
}

function dedupeAndRank(candidates: string[], after: string): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!seen.has(candidate)) {
      seen.add(candidate);
      unique.push(candidate);
    }
  }

  return unique
    .map((text, index) => ({
      text,
      index,
      score: scoreCandidate(text, after)
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.text);
}

function scoreCandidate(text: string, after: string): number {
  let score = 0;

  if (text.length < 2) {
    score -= 5;
  }
  // Discourage runaway completions far past the requested length.
  score -= Math.max(0, text.length - 400) / 100;

  // Penalize candidates that merely echo the text after the cursor.
  const afterHead = after.trimStart().slice(0, 12);
  if (afterHead.length >= 4 && text.includes(afterHead)) {
    score -= 3;
  }

  return score;
}

function isLikelyIncompleteMarkdownToken(linePrefix: string): boolean {
  return /(?:!?\[\[[^\]]*|!?\[[^\]]*|\]\([^)]*|`[^`]*|#[\p{L}\p{N}_/-]*)$/u.test(linePrefix);
}

function isSafeMiddleBoundary(
  linePrefix: string,
  lineSuffix: string
): boolean {
  const left = linePrefix.at(-1) ?? "";
  const right = lineSuffix.at(0) ?? "";

  if (/[A-Za-z0-9_]/.test(left) && /[A-Za-z0-9_]/.test(right)) {
    return false;
  }

  return !isLikelyIncompleteMarkdownToken(linePrefix);
}

function createTimeoutError(timeoutMs: number): Error {
  return new Error(
    `AI 自动补全请求超时（${timeoutMs / 1000} 秒）。本地模型首次加载较慢，可在设置中调大「请求超时」。`
  );
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException
      ? error.name === "AbortError"
      : error instanceof Error && error.name === "AbortError"
  );
}
