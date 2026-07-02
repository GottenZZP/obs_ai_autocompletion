import { Notice, Plugin, Scope } from "obsidian";
import { EditorView } from "@codemirror/view";
import { CompletionEngine } from "./completion-engine";
import {
  createGhostTextExtension,
  handleConfiguredShortcut
} from "./ghost-text-extension";
import {
  createDefaultPromptTemplates,
  normalizePromptTemplates
} from "./prompt-templates";
import { AutocompleteSettingTab } from "./settings";
import { DEFAULT_SHORTCUTS } from "./shortcuts";
import type { AutocompleteSettings, EngineStatus } from "./types";

const DEFAULT_SETTINGS: AutocompleteSettings = {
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
  enableStreaming: false,
  completionMode: "chat",
  enableOutlineContext: true,
  enableStyleSamples: true,
  enableMultiCandidate: false,
  candidateCount: 3,
  enableEditPropagation: false,
  editPropagationDelayMs: 1500,
  editPropagationMaxDocChars: 6000,
  editPropagationExtraGuidance: "",
  ...DEFAULT_SHORTCUTS,
  promptTemplates: createDefaultPromptTemplates(),
  activePromptTemplateId: "default-chinese-autocomplete",
  enableInCodeBlock: false,
  enableInTable: false,
  enableInList: true,
  hideOnBlur: true,
  showStatusBar: true
};

export default class AutocompletePlugin extends Plugin {
  settings: AutocompleteSettings = {
    ...DEFAULT_SETTINGS,
    promptTemplates: createDefaultPromptTemplates()
  };

  private engine: CompletionEngine | null = null;
  private statusBarItem: HTMLElement | null = null;
  private lastErrorNoticeAt = 0;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.engine = new CompletionEngine(
      this.app,
      () => this.settings,
      (status, message) => this.updateStatus(status, message)
    );

    this.registerEditorExtension(
      createGhostTextExtension(this.engine, () => this.settings)
    );
    this.registerDomEvent(
      document,
      "keydown",
      (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || !this.engine) {
          return;
        }

        const view = EditorView.findFromDOM(target);
        if (
          view &&
          handleConfiguredShortcut(
            view,
            event,
            this.engine,
            () => this.settings
          )
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true }
    );
    this.registerObsidianShortcutHandler();
    this.addSettingTab(new AutocompleteSettingTab(this));

    this.addCommand({
      id: "toggle-ai-autocomplete",
      name: "切换 AI 自动补全",
      callback: () => {
        void this.toggleEnabled();
      }
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.engine?.reset();
      })
    );

    this.statusBarItem = this.addStatusBarItem();
    this.statusBarItem.addClass("ai-autocomplete-status");
    this.registerDomEvent(this.statusBarItem, "click", () => {
      void this.toggleEnabled();
    });
    this.updateStatus("idle");
  }

  onunload(): void {
    this.engine?.dispose();
    this.engine = null;
  }

  private registerObsidianShortcutHandler(): void {
    const scope = new Scope(this.app.scope);
    scope.register(null, null, (event) => {
      const activeElement = document.activeElement;
      if (!(activeElement instanceof HTMLElement) || !this.engine) {
        return undefined;
      }

      const view = EditorView.findFromDOM(activeElement);
      if (
        view &&
        handleConfiguredShortcut(
          view,
          event,
          this.engine,
          () => this.settings
        )
      ) {
        return false;
      }
      return undefined;
    });
    this.app.keymap.pushScope(scope);
    this.register(() => {
      this.app.keymap.popScope(scope);
    });
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as
      | Partial<AutocompleteSettings>
      | null;
    const promptTemplates = normalizePromptTemplates(
      stored?.promptTemplates
    );
    const requestedTemplateId = stored?.activePromptTemplateId;
    const activePromptTemplateId = promptTemplates.some(
      (template) => template.id === requestedTemplateId
    )
      ? requestedTemplateId as string
      : promptTemplates[0].id;

    this.settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      promptTemplates,
      activePromptTemplateId
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.engine?.reset();
    this.updateStatus("idle");
  }

  private async toggleEnabled(): Promise<void> {
    this.settings.enabled = !this.settings.enabled;
    await this.saveSettings();
    new Notice(`AI 自动补全已${this.settings.enabled ? "开启" : "关闭"}。`);
  }

  private updateStatus(status: EngineStatus, message?: string): void {
    if (!this.statusBarItem) {
      return;
    }

    this.statusBarItem.toggleClass(
      "is-disabled",
      !this.settings.enabled
    );
    this.statusBarItem.toggleClass("is-error", status === "error");
    this.statusBarItem.toggleClass(
      "is-hidden",
      !this.settings.showStatusBar
    );

    if (!this.settings.enabled) {
      this.statusBarItem.setText("AI补全: 关");
      return;
    }

    if (status === "requesting") {
      this.statusBarItem.setText("AI补全: 生成中");
      return;
    }

    if (status === "error") {
      this.statusBarItem.setText("AI补全: 错误");
      this.showLowFrequencyError(message);
      return;
    }

    this.statusBarItem.setText("AI补全: 开");
  }

  private showLowFrequencyError(message?: string): void {
    const now = Date.now();
    if (now - this.lastErrorNoticeAt < 30000) {
      return;
    }

    this.lastErrorNoticeAt = now;
    new Notice(message || "AI 自动补全请求失败。");
  }
}
