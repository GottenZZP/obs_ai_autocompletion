import {
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type Extension
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  type DecorationSet,
  type ViewUpdate
} from "@codemirror/view";
import { matchesShortcut } from "./shortcuts";
import {
  acceptFocusedEdit,
  dismissEditSuggestion,
  editSuggestionField,
  getEditSuggestion
} from "./edit-propagation";
import type {
  AutocompleteSettings,
  DocEditInfo,
  GhostSuggestion,
  GhostTextHandlers
} from "./types";

interface GhostTextState {
  suggestion: GhostSuggestion | null;
  decorations: DecorationSet;
}

class GhostTextWidget extends WidgetType {
  constructor(
    private readonly text: string,
    private readonly counter: string
  ) {
    super();
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text && other.counter === this.counter;
  }

  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "ai-autocomplete-ghost";
    element.setAttribute("aria-hidden", "true");
    element.textContent = this.text;

    if (this.counter) {
      const counter = document.createElement("span");
      counter.className = "ai-autocomplete-ghost-counter";
      counter.textContent = this.counter;
      element.appendChild(counter);
    }

    return element;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function activeCandidate(suggestion: GhostSuggestion): string {
  return suggestion.candidates[suggestion.activeIndex] ?? "";
}

function buildDecorations(suggestion: GhostSuggestion): DecorationSet {
  const counter =
    suggestion.candidates.length > 1
      ? `‹${suggestion.activeIndex + 1}/${suggestion.candidates.length}›`
      : "";
  const decoration = Decoration.widget({
    widget: new GhostTextWidget(activeCandidate(suggestion), counter),
    side: 1
  }).range(suggestion.from);

  return Decoration.set([decoration]);
}

export const setGhostSuggestionEffect =
  StateEffect.define<GhostSuggestion | null>();

export const cycleCandidateEffect = StateEffect.define<number>();

const emptyGhostState: GhostTextState = {
  suggestion: null,
  decorations: Decoration.none
};

export const ghostTextField = StateField.define<GhostTextState>({
  create: () => emptyGhostState,
  update(value, transaction) {
    let next = transaction.docChanged ? emptyGhostState : value;

    for (const effect of transaction.effects) {
      if (effect.is(setGhostSuggestionEffect)) {
        const suggestion = effect.value;
        next = suggestion
          ? { suggestion, decorations: buildDecorations(suggestion) }
          : emptyGhostState;
      } else if (effect.is(cycleCandidateEffect)) {
        const current = next.suggestion;
        if (current && current.candidates.length > 1) {
          const count = current.candidates.length;
          const activeIndex =
            (current.activeIndex + effect.value + count) % count;
          const suggestion = { ...current, activeIndex };
          next = { suggestion, decorations: buildDecorations(suggestion) };
        }
      }
    }

    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value.decorations)
});

export function getGhostSuggestion(
  state: EditorState
): GhostSuggestion | null {
  return state.field(ghostTextField, false)?.suggestion ?? null;
}

export function showGhostSuggestion(
  view: EditorView,
  suggestion: GhostSuggestion
): void {
  view.dispatch({
    effects: setGhostSuggestionEffect.of(suggestion)
  });
}

export function clearGhostSuggestion(view: EditorView): void {
  if (!getGhostSuggestion(view.state)) {
    return;
  }

  view.dispatch({
    effects: setGhostSuggestionEffect.of(null)
  });
}

export function createGhostTextExtension(
  handlers: GhostTextHandlers,
  getSettings: () => AutocompleteSettings
): Extension {
  return [
    ghostTextField,
    editSuggestionField,
    Prec.highest(
      keymap.of([
        {
          any: (view, event) =>
            handleConfiguredShortcut(
              view,
              event,
              handlers,
              getSettings
            )
        }
      ])
    ),
    EditorView.updateListener.of((update) => {
      const accepted = update.transactions.some((transaction) =>
        transaction.isUserEvent("input.complete")
      );

      handlers.onViewUpdate(
        update.view,
        update.docChanged,
        update.selectionSet,
        accepted
      );

      // Feed genuine user edits (not our own accepts) to edit propagation.
      if (update.docChanged && !accepted) {
        const edit = extractDocEdit(update);
        if (edit) {
          handlers.onDocEdit(update.view, edit);
        }
      }
    }),
    EditorView.domEventHandlers({
      compositionstart: (_event, view) => {
        handlers.onCompositionStart(view);
        return false;
      },
      compositionend: (_event, view) => {
        handlers.onCompositionEnd(view);
        return false;
      },
      blur: (_event, view) => {
        handlers.onBlur(view);
        return false;
      }
    })
  ];
}

// Collapse an update's changes into a single edited region for propagation.
function extractDocEdit(update: ViewUpdate): DocEditInfo | null {
  let fromA = Infinity;
  let toA = -1;
  let fromB = Infinity;
  let toB = -1;

  update.changes.iterChanges((fA, tA, fB, tB) => {
    fromA = Math.min(fromA, fA);
    toA = Math.max(toA, tA);
    fromB = Math.min(fromB, fB);
    toB = Math.max(toB, tB);
  });

  if (toB < 0) {
    return null;
  }

  return {
    fromB,
    toB,
    oldText: update.startState.doc.sliceString(fromA, toA),
    newText: update.state.doc.sliceString(fromB, toB)
  };
}

export function handleConfiguredShortcut(
  view: EditorView,
  event: KeyboardEvent,
  handlers: GhostTextHandlers,
  getSettings: () => AutocompleteSettings
): boolean {
  if (event.repeat) {
    return false;
  }

  const settings = getSettings();

  // Edit-propagation suggestions take priority over ghost-text for accept/dismiss.
  if (getEditSuggestion(view.state)) {
    let editHandled = false;
    if (matchesShortcut(event, settings.acceptShortcut)) {
      editHandled = acceptFocusedEdit(view);
    } else if (matchesShortcut(event, settings.dismissShortcut)) {
      editHandled = dismissEditSuggestion(view);
    }
    if (editHandled) {
      event.preventDefault();
      return true;
    }
  }

  if (!getGhostSuggestion(view.state)) {
    return false;
  }

  let handled = false;
  if (matchesShortcut(event, settings.acceptShortcut)) {
    handled = acceptSuggestion(view);
  } else if (matchesShortcut(event, settings.regenerateShortcut)) {
    handled = refreshSuggestion(view, handlers);
  } else if (matchesShortcut(event, settings.dismissShortcut)) {
    handled = dismissSuggestion(view, handlers);
  } else if (matchesShortcut(event, settings.nextCandidateShortcut)) {
    handled = cycleSuggestion(view, 1);
  } else if (matchesShortcut(event, settings.prevCandidateShortcut)) {
    handled = cycleSuggestion(view, -1);
  }

  if (handled) {
    event.preventDefault();
  }
  return handled;
}

function acceptSuggestion(view: EditorView): boolean {
  const suggestion = getGhostSuggestion(view.state);
  if (!suggestion) {
    return false;
  }

  const selection = view.state.selection.main;
  const line = view.state.doc.lineAt(selection.head);
  const linePrefix = view.state.sliceDoc(line.from, selection.head);
  const lineSuffix = view.state.sliceDoc(selection.head, line.to);

  if (
    !selection.empty ||
    selection.head !== suggestion.from ||
    linePrefix !== suggestion.linePrefix ||
    lineSuffix !== suggestion.lineSuffix
  ) {
    clearGhostSuggestion(view);
    return false;
  }

  const text = activeCandidate(suggestion);
  if (!text) {
    clearGhostSuggestion(view);
    return false;
  }

  view.dispatch({
    changes: {
      from: suggestion.from,
      insert: text
    },
    selection: {
      anchor: suggestion.from + text.length
    },
    effects: setGhostSuggestionEffect.of(null),
    annotations: Transaction.userEvent.of("input.complete")
  });

  return true;
}

function cycleSuggestion(view: EditorView, delta: number): boolean {
  const suggestion = getGhostSuggestion(view.state);
  if (!suggestion || suggestion.candidates.length <= 1) {
    return false;
  }

  view.dispatch({
    effects: cycleCandidateEffect.of(delta)
  });
  return true;
}

function dismissSuggestion(
  view: EditorView,
  handlers: GhostTextHandlers
): boolean {
  if (!getGhostSuggestion(view.state)) {
    return false;
  }

  handlers.onDismissSuggestion(view);
  return true;
}

function refreshSuggestion(
  view: EditorView,
  handlers: GhostTextHandlers
): boolean {
  if (!getGhostSuggestion(view.state)) {
    return false;
  }

  handlers.onRefreshSuggestion(view);
  return true;
}
