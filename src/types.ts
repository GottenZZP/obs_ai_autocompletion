import type { EditorView } from "@codemirror/view";

export type CompletionLength = "sentence" | "paragraph" | "long";
export type MiddleCompletionLength = "phrase" | "sentence" | "paragraph";
export type MiddleTriggerMode = "edit" | "cursor";
export type ProviderPreset = "ollama" | "deepseek";
export type CompletionMode = "chat" | "fim";

export interface PromptTemplate {
  id: string;
  name: string;
  prompt: string;
}

export interface AutocompleteSettings {
  enabled: boolean;
  provider: ProviderPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
  completionLength: CompletionLength;
  enableMiddleCompletion: boolean;
  middleTriggerMode: MiddleTriggerMode;
  middleCompletionLength: MiddleCompletionLength;
  triggerDelayMs: number;
  maxContextChars: number;
  requestTimeoutMs: number;
  temperature: number;
  maxTokensOverride: number | null;
  disableReasoning: boolean;
  enableStreaming: boolean;
  completionMode: CompletionMode;
  enableOutlineContext: boolean;
  enableStyleSamples: boolean;
  enableMultiCandidate: boolean;
  candidateCount: number;
  enableEditPropagation: boolean;
  editPropagationDelayMs: number;
  editPropagationMaxDocChars: number;
  editPropagationExtraGuidance: string;
  acceptShortcut: string;
  dismissShortcut: string;
  regenerateShortcut: string;
  nextCandidateShortcut: string;
  prevCandidateShortcut: string;
  promptTemplates: PromptTemplate[];
  activePromptTemplateId: string;
  enableInCodeBlock: boolean;
  enableInTable: boolean;
  enableInList: boolean;
  hideOnBlur: boolean;
  showStatusBar: boolean;
}

export interface GhostSuggestion {
  candidates: string[];
  activeIndex: number;
  from: number;
  requestId: number;
  linePrefix: string;
  lineSuffix: string;
}

export interface MarkdownContext {
  before: string;
  after: string;
  headingChain: string[];
  outline: string[];
  frontmatter: string;
  styleSamples: string[];
  currentLine: string;
  linePrefix: string;
  inFrontmatter: boolean;
  inCodeBlock: boolean;
  inTable: boolean;
  inList: boolean;
  inQuote: boolean;
}

export interface CompletionRequestContext extends MarkdownContext {
  filePath: string;
  cursor: number;
  isMiddleCompletion: boolean;
}

// The user edit that triggers an edit-propagation pass.
export interface DocEditInfo {
  fromB: number;
  toB: number;
  oldText: string;
  newText: string;
}

// One suggested consequential edit elsewhere in the document.
export interface EditSite {
  from: number;
  to: number;
  oldText: string;
  newText: string;
}

export interface EditSuggestion {
  sites: EditSite[];
  activeIndex: number;
  requestId: number;
  // Original number of sites when the suggestion was first shown, so the
  // step-through UI can render a stable "‹done/total›" progress counter as
  // sites are applied and removed from `sites`.
  total: number;
}

export interface GhostTextHandlers {
  onViewUpdate(view: EditorView, docChanged: boolean, selectionChanged: boolean, accepted: boolean): void;
  onDocEdit(view: EditorView, edit: DocEditInfo): void;
  onRefreshSuggestion(view: EditorView): void;
  onDismissSuggestion(view: EditorView): void;
  onCompositionStart(view: EditorView): void;
  onCompositionEnd(view: EditorView): void;
  onBlur(view: EditorView): void;
}

export type EngineStatus = "idle" | "requesting" | "error";
