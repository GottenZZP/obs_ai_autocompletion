import type { App } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { clearGhostSuggestion, showGhostSuggestion } from "./ghost-text-extension";
import { analyzeMarkdownContext } from "./markdown-context";
import { OpenAICompatibleClient } from "./openai-compatible-client";
import { buildMessages, cleanCompletion, getMaxTokens } from "./prompt";
import type {
  AutocompleteSettings,
  CompletionRequestContext,
  EngineStatus,
  GhostTextHandlers
} from "./types";

type StatusCallback = (status: EngineStatus, message?: string) => void;
type TriggerReason = "edit" | "cursor";

export class CompletionEngine implements GhostTextHandlers {
  private readonly client = new OpenAICompatibleClient();
  private readonly composingViews = new WeakSet<EditorView>();
  private timer: number | null = null;
  private controller: AbortController | null = null;
  private requestId = 0;
  private activeView: EditorView | null = null;

  constructor(
    private readonly app: App,
    private readonly getSettings: () => AutocompleteSettings,
    private readonly onStatus: StatusCallback
  ) {}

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
  }

  reset(): void {
    if (this.activeView) {
      clearGhostSuggestion(this.activeView);
    }
    this.cancelPending();
    this.activeView = null;
  }

  private schedule(view: EditorView, reason: TriggerReason): void {
    this.activeView = view;
    const settings = this.getSettings();
    if (!settings.enabled || this.composingViews.has(view)) {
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
    const timeout = window.setTimeout(
      () => controller.abort(),
      settings.requestTimeoutMs
    );

    this.onStatus("requesting");

    try {
      const raw = await this.client.complete(
        settings,
        buildMessages(context, settings),
        controller.signal,
        getMaxTokens(
          settings,
          context.isMiddleCompletion
            ? settings.middleCompletionLength
            : undefined
        )
      );
      const text = cleanCompletion(
        raw,
        context.before,
        context.after,
        context.isMiddleCompletion
          ? settings.middleCompletionLength
          : undefined
      );

      if (
        !text ||
        requestId !== this.requestId ||
        controller.signal.aborted ||
        !this.isContextStillValid(view, context)
      ) {
        return;
      }

      showGhostSuggestion(view, {
        text,
        from: context.cursor,
        requestId,
        linePrefix: context.linePrefix,
        lineSuffix: view.state.sliceDoc(
          context.cursor,
          view.state.doc.lineAt(context.cursor).to
        )
      });
      this.onStatus("idle");
    } catch (error) {
      if (!isAbortError(error)) {
        const message =
          error instanceof Error ? error.message : "AI 自动补全请求失败";
        this.onStatus("error", message);
      }
    } finally {
      window.clearTimeout(timeout);
      if (this.controller === controller) {
        this.controller = null;
      }
      if (requestId === this.requestId && !controller.signal.aborted) {
        this.onStatus("idle");
      }
    }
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

function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException
      ? error.name === "AbortError"
      : error instanceof Error && error.name === "AbortError"
  );
}
