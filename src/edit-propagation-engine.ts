import type { EditorView } from "@codemirror/view";
import { analyzeMarkdownContext } from "./markdown-context";
import { OpenAICompatibleClient } from "./openai-compatible-client";
import {
  clearEditSuggestion,
  getEditSuggestion,
  showEditSuggestion
} from "./edit-propagation";
import {
  buildEditPropagationMessages,
  parseEditPropagationResponse,
  resolveEdits
} from "./edit-propagation-prompt";
import type { AutocompleteSettings, DocEditInfo } from "./types";

// Structured JSON responses need more room than a plain completion.
const EDIT_MAX_TOKENS = 512;
const EDIT_TEMPERATURE = 0.1;
// Only ASCII word characters extend the diff outward. CJK text has no spaces,
// so \p{L} would treat an entire run of Han characters as one "word" and
// swallow the whole sentence — the minimal prefix/suffix diff is already clean
// for CJK, so we must not expand it there.
const WORD_CHAR = /[A-Za-z0-9_]/;

// Diagnostics for the edit-propagation trigger pipeline. Flip to true to trace
// the burst → diff → request → resolve flow in the developer console.
const EDIT_PROP_DEBUG = false;
function debug(...args: unknown[]): void {
  if (EDIT_PROP_DEBUG) {
    console.log("[edit-prop]", ...args);
  }
}

export class EditPropagationEngine {
  private readonly client = new OpenAICompatibleClient();
  private timer: number | null = null;
  private controller: AbortController | null = null;
  private requestId = 0;
  // Document text captured before the current burst of edits started, so we
  // can compute the *net* change (e.g. whole "SiLU"->"Swish") rather than the
  // last atomic keystroke.
  private burstBaseline: string | null = null;

  constructor(
    private readonly getSettings: () => AutocompleteSettings,
    private readonly isComposing: (view: EditorView) => boolean
  ) {}

  handleEdit(view: EditorView, edit: DocEditInfo): void {
    const settings = this.getSettings();

    debug("handleEdit", {
      oldText: edit.oldText,
      newText: edit.newText,
      fromB: edit.fromB,
      toB: edit.toB,
      composing: this.isComposing(view)
    });

    clearEditSuggestion(view);

    // Feature fully off / not configured → drop all burst state and bail.
    // Edit propagation always uses its own chat/completions request, so it is
    // independent of settings.completionMode (works even in FIM mode).
    if (
      !settings.enabled ||
      !settings.enableEditPropagation ||
      !settings.baseUrl.trim() ||
      !settings.model.trim()
    ) {
      debug("gate: disabled", {
        enabled: settings.enabled,
        enableEditPropagation: settings.enableEditPropagation,
        hasBaseUrl: Boolean(settings.baseUrl.trim()),
        hasModel: Boolean(settings.model.trim())
      });
      this.reset();
      return;
    }

    // A newer edit supersedes any in-flight request — but does NOT touch the
    // burst baseline (the burst is still ongoing).
    this.cancelInFlight();

    // Capture the pre-burst document exactly once, by reverting this atomic
    // edit. This runs even during IME composition (crucially): the previous
    // version nulled the baseline on every composing keystroke, so a Chinese
    // (pinyin) edit could never accumulate a clean baseline and 中文 never
    // triggered.
    if (this.burstBaseline === null) {
      const currentDoc = view.state.sliceDoc(0, view.state.doc.length);
      this.burstBaseline =
        currentDoc.slice(0, edit.fromB) +
        edit.oldText +
        currentDoc.slice(edit.toB);
      debug("captured baseline");
    }

    this.restartTimer(view, settings.editPropagationDelayMs);
  }

  reset(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.cancelInFlight();
    this.burstBaseline = null;
  }

  dispose(): void {
    this.reset();
  }

  private restartTimer(view: EditorView, delayMs: number): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    debug("scheduled", { delayMs });
    this.timer = window.setTimeout(() => this.onIdle(view), delayMs);
  }

  private onIdle(view: EditorView): void {
    this.timer = null;

    // Never fire mid-composition: wait for the IME to commit so the net diff
    // sees the finished characters ("有效"), not pinyin fragments ("yb xc").
    if (this.isComposing(view)) {
      debug("still composing, waiting");
      this.restartTimer(view, this.getSettings().editPropagationDelayMs);
      return;
    }

    const baseline = this.burstBaseline;
    this.burstBaseline = null;
    debug("timer fired", { hasBaseline: baseline !== null });
    if (baseline !== null) {
      void this.requestPropagation(view, baseline);
    }
  }

  private async requestPropagation(
    view: EditorView,
    baseline: string
  ): Promise<void> {
    const settings = this.getSettings();
    const currentDoc = view.state.sliceDoc(0, view.state.doc.length);

    const edit = diffEdit(baseline, currentDoc);
    if (!edit) {
      debug("diffEdit: no net change");
      return; // no net change (e.g. typed then deleted back)
    }
    debug("diffEdit", {
      oldText: edit.oldText,
      newText: edit.newText,
      fromB: edit.fromB,
      toB: edit.toB
    });

    if (currentDoc.length > settings.editPropagationMaxDocChars) {
      debug("skip: doc too long", {
        length: currentDoc.length,
        max: settings.editPropagationMaxDocChars
      });
      return;
    }

    // Skip edits landing inside frontmatter or code blocks.
    const context = analyzeMarkdownContext(
      view.state,
      edit.toB,
      settings.maxContextChars
    );
    if (context.inFrontmatter || context.inCodeBlock) {
      debug("skip: inside frontmatter/code block", {
        inFrontmatter: context.inFrontmatter,
        inCodeBlock: context.inCodeBlock
      });
      return;
    }

    const requestId = ++this.requestId;
    const controller = new AbortController();
    this.controller = controller;
    const timeout = window.setTimeout(
      () => controller.abort(),
      settings.requestTimeoutMs
    );

    try {
      const raw = await this.client.complete(
        settings,
        buildEditPropagationMessages(
          currentDoc,
          edit,
          settings.editPropagationExtraGuidance
        ),
        controller.signal,
        EDIT_MAX_TOKENS,
        EDIT_TEMPERATURE
      );

      if (requestId !== this.requestId || controller.signal.aborted) {
        debug("stale response discarded");
        return;
      }

      debug("raw response", raw);

      // Re-read in case the document changed while awaiting.
      const latestDoc = view.state.sliceDoc(0, view.state.doc.length);
      const items = parseEditPropagationResponse(raw);
      const sites = resolveEdits(items, latestDoc, edit);
      debug("parsed", { itemCount: items.length, siteCount: sites.length });

      if (getEditSuggestion(view.state) || sites.length === 0) {
        debug("nothing to show", {
          alreadyShowing: Boolean(getEditSuggestion(view.state)),
          siteCount: sites.length
        });
        return;
      }

      debug("showing suggestion", { siteCount: sites.length });
      showEditSuggestion(view, {
        sites,
        activeIndex: 0,
        requestId,
        total: sites.length
      });
    } catch (error) {
      // Edit propagation is best-effort; swallow errors silently so it never
      // disrupts normal editing — but log while diagnosing.
      debug("request error", error);
    } finally {
      window.clearTimeout(timeout);
      if (this.controller === controller) {
        this.controller = null;
      }
    }
  }

  // Abort any in-flight request and invalidate its response, without touching
  // the pending idle timer or the burst baseline.
  private cancelInFlight(): void {
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }

    this.requestId += 1;
  }
}

// Diff two document versions into a single changed region, expanded outward to
// whole-word boundaries so a rename reads as e.g. "SiLU"->"Swish" rather than
// the minimal "iLU"->"wish".
function diffEdit(before: string, after: string): DocEditInfo | null {
  const maxStart = Math.min(before.length, after.length);
  let start = 0;
  while (start < maxStart && before[start] === after[start]) {
    start += 1;
  }

  let endBefore = before.length;
  let endAfter = after.length;
  while (
    endBefore > start &&
    endAfter > start &&
    before[endBefore - 1] === after[endAfter - 1]
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }

  if (endBefore === start && endAfter === start) {
    return null; // identical
  }

  // Expand left over the shared prefix while it is a word character. Both
  // slices grow on the left by the same shared char, so only `start` moves.
  while (start > 0 && WORD_CHAR.test(after[start - 1])) {
    start -= 1;
  }

  // Expand right over the shared suffix while it is a word character.
  while (endAfter < after.length && WORD_CHAR.test(after[endAfter])) {
    endAfter += 1;
    endBefore += 1;
  }

  return {
    fromB: start,
    toB: endAfter,
    oldText: before.slice(start, endBefore),
    newText: after.slice(start, endAfter)
  };
}
