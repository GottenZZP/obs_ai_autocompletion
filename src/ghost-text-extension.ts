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
  type DecorationSet
} from "@codemirror/view";
import type { GhostSuggestion, GhostTextHandlers } from "./types";

interface GhostTextState {
  suggestion: GhostSuggestion | null;
  decorations: DecorationSet;
}

class GhostTextWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "ai-autocomplete-ghost";
    element.textContent = this.text;
    element.setAttribute("aria-hidden", "true");
    return element;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export const setGhostSuggestionEffect =
  StateEffect.define<GhostSuggestion | null>();

const emptyGhostState: GhostTextState = {
  suggestion: null,
  decorations: Decoration.none
};

export const ghostTextField = StateField.define<GhostTextState>({
  create: () => emptyGhostState,
  update(value, transaction) {
    let next = transaction.docChanged ? emptyGhostState : value;

    for (const effect of transaction.effects) {
      if (!effect.is(setGhostSuggestionEffect)) {
        continue;
      }

      const suggestion = effect.value;
      if (!suggestion) {
        next = emptyGhostState;
        continue;
      }

      const decoration = Decoration.widget({
        widget: new GhostTextWidget(suggestion.text),
        side: 1
      }).range(suggestion.from);

      next = {
        suggestion,
        decorations: Decoration.set([decoration])
      };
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
  handlers: GhostTextHandlers
): Extension {
  const suggestionKeymap = Prec.highest(
    keymap.of([
      {
        key: "Tab",
        run: acceptSuggestion
      },
      {
        key: "Escape",
        run: dismissSuggestion
      }
    ])
  );

  return [
    ghostTextField,
    suggestionKeymap,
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

  view.dispatch({
    changes: {
      from: suggestion.from,
      insert: suggestion.text
    },
    selection: {
      anchor: suggestion.from + suggestion.text.length
    },
    effects: setGhostSuggestionEffect.of(null),
    annotations: Transaction.userEvent.of("input.complete")
  });

  return true;
}

function dismissSuggestion(view: EditorView): boolean {
  if (!getGhostSuggestion(view.state)) {
    return false;
  }

  clearGhostSuggestion(view);
  return true;
}
