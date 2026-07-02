import {
  StateEffect,
  StateField,
  Transaction,
  type EditorState,
  type Range
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet
} from "@codemirror/view";
import type { EditSite, EditSuggestion } from "./types";

interface EditSuggestionState {
  suggestion: EditSuggestion | null;
  decorations: DecorationSet;
}

class EditInsertWidget extends WidgetType {
  constructor(
    private readonly text: string,
    private readonly focused: boolean,
    private readonly counter: string
  ) {
    super();
  }

  eq(other: EditInsertWidget): boolean {
    return (
      other.text === this.text &&
      other.focused === this.focused &&
      other.counter === this.counter
    );
  }

  toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = this.focused
      ? "ai-edit-new ai-edit-focused"
      : "ai-edit-new";
    element.setAttribute("aria-hidden", "true");
    element.textContent = this.text;

    // Show a ‹current/total› progress counter on the focused site so the user
    // knows how far along the step-through they are and how many remain.
    if (this.counter) {
      const counter = document.createElement("span");
      counter.className = "ai-edit-counter";
      counter.textContent = this.counter;
      element.appendChild(counter);
    }

    return element;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildEditDecorations(suggestion: EditSuggestion): DecorationSet {
  const sites = suggestion.sites
    .map((site, index) => ({ site, index }))
    .sort((a, b) => a.site.from - b.site.from || a.site.to - b.site.to);

  // "‹done/total›" — how many sites have been applied plus the current one,
  // out of the original total. Shown only on the focused site.
  const applied = suggestion.total - suggestion.sites.length;
  const counter = `‹${applied + 1}/${suggestion.total}›`;

  const decorations: Range<Decoration>[] = [];
  for (const { site, index } of sites) {
    const focused = index === suggestion.activeIndex;

    // Strikethrough over the old text (only when there is a range to mark).
    if (site.to > site.from) {
      decorations.push(
        Decoration.mark({
          class: focused ? "ai-edit-old ai-edit-old-focused" : "ai-edit-old"
        }).range(site.from, site.to)
      );
    }

    // Inserted replacement shown right after the old text. The focused site
    // always gets a widget (even a pure deletion) so the counter is visible.
    if (site.newText || focused) {
      decorations.push(
        Decoration.widget({
          widget: new EditInsertWidget(
            site.newText,
            focused,
            focused ? counter : ""
          ),
          side: 1
        }).range(site.to)
      );
    }
  }

  return Decoration.set(decorations, true);
}

export const setEditSuggestionEffect =
  StateEffect.define<EditSuggestion | null>();

const emptyEditState: EditSuggestionState = {
  suggestion: null,
  decorations: Decoration.none
};

export const editSuggestionField = StateField.define<EditSuggestionState>({
  create: () => emptyEditState,
  update(value, transaction) {
    // Any doc change clears the suggestion unless the same transaction carries
    // a fresh suggestion (e.g. after applying one site with the rest mapped).
    let next = transaction.docChanged ? emptyEditState : value;

    for (const effect of transaction.effects) {
      if (effect.is(setEditSuggestionEffect)) {
        const suggestion = effect.value;
        next = suggestion
          ? { suggestion, decorations: buildEditDecorations(suggestion) }
          : emptyEditState;
      }
    }

    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value.decorations)
});

export function getEditSuggestion(
  state: EditorState
): EditSuggestion | null {
  return state.field(editSuggestionField, false)?.suggestion ?? null;
}

export function showEditSuggestion(
  view: EditorView,
  suggestion: EditSuggestion
): void {
  view.dispatch({
    effects: setEditSuggestionEffect.of(suggestion)
  });
}

export function clearEditSuggestion(view: EditorView): void {
  if (!getEditSuggestion(view.state)) {
    return;
  }

  view.dispatch({
    effects: setEditSuggestionEffect.of(null)
  });
}

export function dismissEditSuggestion(view: EditorView): boolean {
  return clearEditSuggestionIfPresent(view);
}

function clearEditSuggestionIfPresent(view: EditorView): boolean {
  if (!getEditSuggestion(view.state)) {
    return false;
  }

  view.dispatch({
    effects: setEditSuggestionEffect.of(null)
  });
  return true;
}

// Apply the currently focused site, then jump to the next remaining site
// (Cursor-style step-through). Returns true if the key was consumed.
export function acceptFocusedEdit(view: EditorView): boolean {
  const suggestion = getEditSuggestion(view.state);
  if (!suggestion || suggestion.sites.length === 0) {
    return false;
  }

  const { site, remaining } = splitAtActive(view.state, suggestion);
  if (!site) {
    // The focused site no longer matches the document; drop it and re-show
    // the rest so the user can continue, or clear if nothing is left.
    if (remaining.length === 0) {
      clearEditSuggestion(view);
    } else {
      showEditSuggestion(view, {
        sites: remaining,
        activeIndex: 0,
        requestId: suggestion.requestId,
        total: suggestion.total
      });
    }
    return true;
  }

  const insert = site.newText;
  const cursorAfter = site.from + insert.length;

  if (remaining.length === 0) {
    view.dispatch({
      changes: { from: site.from, to: site.to, insert },
      selection: { anchor: cursorAfter },
      effects: setEditSuggestionEffect.of(null),
      annotations: Transaction.userEvent.of("input.complete")
    });
    return true;
  }

  // Shift sites that sit after the applied change so their ranges stay valid.
  const delta = insert.length - (site.to - site.from);
  const mapped: EditSite[] = remaining.map((entry) =>
    entry.from >= site.to
      ? {
          ...entry,
          from: entry.from + delta,
          to: entry.to + delta
        }
      : entry
  );

  const nextIndex = pickNextIndex(mapped, cursorAfter);
  const focus = mapped[nextIndex];

  view.dispatch({
    changes: { from: site.from, to: site.to, insert },
    selection: { anchor: focus.from },
    effects: setEditSuggestionEffect.of({
      sites: mapped,
      activeIndex: nextIndex,
      requestId: suggestion.requestId,
      total: suggestion.total
    }),
    annotations: Transaction.userEvent.of("input.complete"),
    scrollIntoView: true
  });
  return true;
}

function splitAtActive(
  state: EditorState,
  suggestion: EditSuggestion
): { site: EditSite | null; remaining: EditSite[] } {
  const active = suggestion.sites[suggestion.activeIndex];
  const remaining = suggestion.sites.filter(
    (_, index) => index !== suggestion.activeIndex
  );

  if (!active || state.sliceDoc(active.from, active.to) !== active.oldText) {
    return { site: null, remaining };
  }

  return { site: active, remaining };
}

// Prefer the next site at or after the just-applied position, wrapping around.
function pickNextIndex(sites: EditSite[], cursor: number): number {
  let best = -1;
  for (let index = 0; index < sites.length; index += 1) {
    if (sites[index].from >= cursor) {
      best = index;
      break;
    }
  }
  return best === -1 ? 0 : best;
}
