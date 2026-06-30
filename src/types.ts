import type { EditorView } from "@codemirror/view";

export type CompletionLength = "sentence" | "paragraph" | "long";
export type MiddleCompletionLength = "phrase" | "sentence" | "paragraph";
export type MiddleTriggerMode = "edit" | "cursor";
export type ProviderPreset = "ollama" | "deepseek";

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
  promptTemplates: PromptTemplate[];
  activePromptTemplateId: string;
  enableInCodeBlock: boolean;
  enableInTable: boolean;
  enableInList: boolean;
  hideOnBlur: boolean;
  showStatusBar: boolean;
}

export interface GhostSuggestion {
  text: string;
  from: number;
  requestId: number;
  linePrefix: string;
  lineSuffix: string;
}

export interface MarkdownContext {
  before: string;
  after: string;
  headingChain: string[];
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

export interface GhostTextHandlers {
  onViewUpdate(view: EditorView, docChanged: boolean, selectionChanged: boolean, accepted: boolean): void;
  onCompositionStart(view: EditorView): void;
  onCompositionEnd(view: EditorView): void;
  onBlur(view: EditorView): void;
}

export type EngineStatus = "idle" | "requesting" | "error";
