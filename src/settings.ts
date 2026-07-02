import {
  DropdownComponent,
  Notice,
  Platform,
  PluginSettingTab,
  Setting
} from "obsidian";
import { OpenAICompatibleClient } from "./openai-compatible-client";
import {
  createPromptTemplateId,
  DEFAULT_PROMPT_TEMPLATE
} from "./prompt-templates";
import {
  DEFAULT_SHORTCUTS,
  eventToShortcut,
  formatShortcutForDisplay,
  hasShortcutConflict,
  type ShortcutSettingKey
} from "./shortcuts";
import type AutocompletePlugin from "./main";
import type {
  CompletionLength,
  CompletionMode,
  MiddleCompletionLength,
  MiddleTriggerMode,
  ProviderPreset
} from "./types";

const PROVIDER_PRESETS: Record<
  ProviderPreset,
  { baseUrl: string }
> = {
  ollama: {
    baseUrl: "http://localhost:11434/v1"
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com"
  }
};

export class AutocompleteSettingTab extends PluginSettingTab {
  private readonly client = new OpenAICompatibleClient();
  private availableModels: string[] = [];

  constructor(private readonly plugin: AutocompletePlugin) {
    super(plugin.app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const settings = this.plugin.settings;
    containerEl.empty();

    containerEl.createEl("h2", { text: "AI 自动补全" });

    new Setting(containerEl)
      .setName("启用自动补全")
      .setDesc("在编辑器中显示 AI 预测的后续文本。")
      .addToggle((toggle) =>
        toggle.setValue(settings.enabled).onChange(async (value) => {
          settings.enabled = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("服务商预设")
      .setDesc("选择后自动填写对应的 API Base URL。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("ollama", "Ollama")
          .addOption("deepseek", "DeepSeek")
          .setValue(settings.provider)
          .onChange(async (value) => {
            const provider = value as ProviderPreset;
            settings.provider = provider;
            settings.baseUrl = PROVIDER_PRESETS[provider].baseUrl;
            settings.model = "";
            this.availableModels = [];
            await this.plugin.saveSettings();
            this.display();
          })
      );

    new Setting(containerEl)
      .setName("API Base URL")
      .setDesc("预设会自动填写；远程 Ollama 等场景可以手动修改。")
      .addText((text) =>
        text
          .setPlaceholder("http://localhost:11434/v1")
          .setValue(settings.baseUrl)
          .onChange(async (value) => {
            settings.baseUrl = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("API Key")
      .setDesc(
        settings.provider === "deepseek"
          ? "DeepSeek 必须填写 API Key。"
          : "Ollama 通常可以留空。"
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.apiKey).onChange(async (value) => {
          settings.apiKey = value.trim();
          await this.plugin.saveSettings();
        });
      });

    let modelDropdown: DropdownComponent | null = null;
    new Setting(containerEl)
      .setName("模型")
      .setDesc("从当前 API 获取模型列表后选择。")
      .addDropdown((dropdown) => {
        modelDropdown = dropdown;
        populateModelDropdown(
          dropdown,
          this.availableModels,
          settings.model
        );
        dropdown.onChange(async (value) => {
          settings.model = value;
          await this.plugin.saveSettings();
        });
      })
      .addButton((button) =>
        button.setButtonText("获取模型").onClick(async () => {
          if (!settings.baseUrl.trim()) {
            new Notice("请先填写 Base URL。");
            return;
          }
          if (settings.provider === "deepseek" && !settings.apiKey.trim()) {
            new Notice("请先填写 DeepSeek API Key。");
            return;
          }

          button.setDisabled(true).setButtonText("获取中...");
          const controller = new AbortController();
          const timeout = window.setTimeout(
            () => controller.abort(),
            settings.requestTimeoutMs
          );

          try {
            const models = await this.client.listModels(
              settings,
              controller.signal
            );
            if (models.length === 0) {
              throw new Error("接口未返回可用模型。");
            }

            this.availableModels = models;
            const nextModel = models.includes(settings.model)
              ? settings.model
              : "";
            settings.model = nextModel;
            if (modelDropdown) {
              populateModelDropdown(modelDropdown, models, nextModel);
            }
            await this.plugin.saveSettings();
            new Notice(`已获取 ${models.length} 个模型。`);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "未知错误";
            new Notice(`获取模型失败：${message}`);
          } finally {
            window.clearTimeout(timeout);
            button.setDisabled(false).setButtonText("获取模型");
          }
        })
      );

    new Setting(containerEl)
      .setName("测试连接")
      .setDesc("发送一个最小请求，检查当前 API 和模型配置。")
      .addButton((button) =>
        button.setButtonText("测试").onClick(async () => {
          if (!settings.baseUrl.trim() || !settings.model.trim()) {
            new Notice("请先填写 Base URL 并选择模型。");
            return;
          }

          button.setDisabled(true).setButtonText("测试中...");
          const controller = new AbortController();
          const timeout = window.setTimeout(
            () => controller.abort(),
            settings.requestTimeoutMs
          );

          try {
            const result = await this.client.complete(
              settings,
              [
                {
                  role: "system",
                  content: "只回答 OK。"
                },
                {
                  role: "user",
                  content: "连接测试"
                }
              ],
              controller.signal
            );
            if (!result.trim()) {
              throw new Error(
                "服务返回了空内容；若模型启用了推理，请开启“关闭模型推理”。"
              );
            }
            new Notice("AI 服务连接成功。");
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "未知错误";
            new Notice(`连接失败：${message}`);
          } finally {
            window.clearTimeout(timeout);
            button.setDisabled(false).setButtonText("测试");
          }
        })
      );

    containerEl.createEl("h3", { text: "提示词模板" });

    const activeTemplate =
      settings.promptTemplates.find(
        (template) => template.id === settings.activePromptTemplateId
      ) ?? settings.promptTemplates[0];

    new Setting(containerEl)
      .setName("当前模板")
      .setDesc("选择自动补全使用的提示词模板。")
      .addDropdown((dropdown) => {
        for (const template of settings.promptTemplates) {
          dropdown.addOption(template.id, template.name);
        }
        dropdown
          .setValue(activeTemplate.id)
          .onChange(async (value) => {
            settings.activePromptTemplateId = value;
            await this.plugin.saveSettings();
            this.display();
          });
      })
      .addButton((button) =>
        button.setButtonText("新建").onClick(async () => {
          const id = createPromptTemplateId(settings.promptTemplates);
          settings.promptTemplates = [
            ...settings.promptTemplates,
            {
              id,
              name: getNewTemplateName(settings.promptTemplates.length),
              prompt: activeTemplate.prompt
            }
          ];
          settings.activePromptTemplateId = id;
          await this.plugin.saveSettings();
          this.display();
        })
      )
      .addButton((button) => {
        button
          .setButtonText("删除")
          .setWarning()
          .setDisabled(settings.promptTemplates.length <= 1)
          .onClick(async () => {
            if (settings.promptTemplates.length <= 1) {
              return;
            }

            settings.promptTemplates = settings.promptTemplates.filter(
              (template) => template.id !== activeTemplate.id
            );
            settings.activePromptTemplateId =
              settings.promptTemplates[0].id;
            await this.plugin.saveSettings();
            this.display();
          });
      });

    new Setting(containerEl)
      .setName("模板名称")
      .setDesc("用于在模板列表中识别这套提示词。")
      .addText((text) =>
        text.setValue(activeTemplate.name).onChange(async (value) => {
          activeTemplate.name = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("提示词")
      .setDesc(
        "填写角色、语气和续写要求。补全长度及 Markdown 格式约束会由插件自动追加。"
      )
      .addTextArea((text) => {
        text.inputEl.rows = 10;
        text.inputEl.addClass("ai-autocomplete-prompt-editor");
        text.setValue(activeTemplate.prompt).onChange(async (value) => {
          activeTemplate.prompt = value;
          await this.plugin.saveSettings();
        });
      })
      .addButton((button) =>
        button.setButtonText("恢复默认").onClick(async () => {
          activeTemplate.prompt = DEFAULT_PROMPT_TEMPLATE.prompt;
          await this.plugin.saveSettings();
          this.display();
        })
      );

    containerEl.createEl("h3", { text: "补全行为" });

    new Setting(containerEl)
      .setName("补全长度")
      .setDesc("控制每次建议的目标长度。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("sentence", "一句话")
          .addOption("paragraph", "一小段")
          .addOption("long", "较长段落")
          .setValue(settings.completionLength)
          .onChange(async (value) => {
            settings.completionLength = value as CompletionLength;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("文本中间补全")
      .setDesc("在同一行已有后文时，预测并显示应插入在光标处的文本。")
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableMiddleCompletion)
          .onChange(async (value) => {
            settings.enableMiddleCompletion = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("中间补全触发方式")
      .setDesc("编辑后触发更节省请求；光标停顿触发也会在移动光标后请求。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("edit", "仅编辑后触发")
          .addOption("cursor", "编辑或光标停顿触发")
          .setValue(settings.middleTriggerMode)
          .onChange(async (value) => {
            settings.middleTriggerMode = value as MiddleTriggerMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("中间补全长度")
      .setDesc("单独控制文本中间建议的目标长度。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("phrase", "短语")
          .addOption("sentence", "一句话")
          .addOption("paragraph", "一小段")
          .setValue(settings.middleCompletionLength)
          .onChange(async (value) => {
            settings.middleCompletionLength =
              value as MiddleCompletionLength;
            await this.plugin.saveSettings();
          })
      );

    addNumberSetting(
      containerEl,
      "触发延迟",
      "停止输入后等待多少毫秒再请求补全。",
      settings.triggerDelayMs,
      100,
      10000,
      async (value) => {
        settings.triggerDelayMs = value;
        await this.plugin.saveSettings();
      }
    );

    addNumberSetting(
      containerEl,
      "最大上下文字符数",
      "发送给模型的光标前文本上限。",
      settings.maxContextChars,
      200,
      20000,
      async (value) => {
        settings.maxContextChars = value;
        await this.plugin.saveSettings();
      }
    );

    addNumberSetting(
      containerEl,
      "请求超时",
      "AI 请求的超时时间，单位为毫秒。",
      settings.requestTimeoutMs,
      1000,
      120000,
      async (value) => {
        settings.requestTimeoutMs = value;
        await this.plugin.saveSettings();
      }
    );

    new Setting(containerEl)
      .setName("Temperature")
      .setDesc("数值越低，补全越稳定。")
      .addSlider((slider) =>
        slider
          .setLimits(0, 1.5, 0.1)
          .setDynamicTooltip()
          .setValue(settings.temperature)
          .onChange(async (value) => {
            settings.temperature = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("最大生成 Tokens")
      .setDesc("留空时根据补全长度自动选择。")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = "4000";
        text
          .setPlaceholder("自动")
          .setValue(
            settings.maxTokensOverride === null
              ? ""
              : String(settings.maxTokensOverride)
          )
          .onChange(async (raw) => {
            const trimmed = raw.trim();
            if (!trimmed) {
              settings.maxTokensOverride = null;
            } else {
              const value = Number(trimmed);
              if (!Number.isFinite(value)) {
                return;
              }
              settings.maxTokensOverride = Math.min(
                4000,
                Math.max(1, Math.round(value))
              );
            }
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("关闭模型推理")
      .setDesc(
        settings.provider === "deepseek"
          ? "DeepSeek 使用 thinking.type=disabled，减少自动补全延迟和推理消耗。"
          : "Ollama 使用 reasoning_effort=none，避免短补全的预算被推理内容占用。"
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.disableReasoning).onChange(async (value) => {
          settings.disableReasoning = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("流式显示补全")
      .setDesc("默认关闭。开启后，模型生成的内容会逐步显示为 ghost text。")
      .addToggle((toggle) =>
        toggle.setValue(settings.enableStreaming).onChange(async (value) => {
          settings.enableStreaming = value;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl("h3", { text: "上下文增强" });

    new Setting(containerEl)
      .setName("补全模式")
      .setDesc(
        "Chat 模式通用；FIM（填充中间）模式直接给模型光标前后文，中间补全更贴合，仅 DeepSeek 等支持 /completions 的服务有效。"
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("chat", "Chat 对话补全")
          .addOption("fim", "FIM 填充补全")
          .setValue(settings.completionMode)
          .onChange(async (value) => {
            settings.completionMode = value as CompletionMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("注入笔记大纲")
      .setDesc("把当前笔记的标题大纲和属性发送给模型，帮助它理解整体主题。")
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableOutlineContext)
          .onChange(async (value) => {
            settings.enableOutlineContext = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("注入风格示例")
      .setDesc("附上你在本文较早写的几段文字作为示例，让补全更贴近你的语气和用词。")
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableStyleSamples)
          .onChange(async (value) => {
            settings.enableStyleSamples = value;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("h3", { text: "多候选" });

    new Setting(containerEl)
      .setName("多候选补全")
      .setDesc(
        "每次并发生成多个候选，用切换快捷键循环选择。会按候选数量成倍消耗 token，并在开启时禁用流式显示。"
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableMultiCandidate)
          .onChange(async (value) => {
            settings.enableMultiCandidate = value;
            await this.plugin.saveSettings();
          })
      );

    addNumberSetting(
      containerEl,
      "候选数量",
      "每次生成的候选数量；越多越发散，但延迟和成本越高。",
      settings.candidateCount,
      2,
      5,
      async (value) => {
        settings.candidateCount = value;
        await this.plugin.saveSettings();
      }
    );

    containerEl.createEl("h3", { text: "编辑传播（实验）" });

    new Setting(containerEl)
      .setName("启用编辑传播")
      .setDesc(
        "修改某处后，让模型推断文中其它应当连带修改的地方，以删除线+新词提示；Tab 逐处应用，Esc 全部放弃。独立走 chat 请求（与补全模式无关），会按整篇文档计费。"
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableEditPropagation)
          .onChange(async (value) => {
            settings.enableEditPropagation = value;
            await this.plugin.saveSettings();
          })
      );

    addNumberSetting(
      containerEl,
      "触发延迟（毫秒）",
      "修改停顿多久后请求编辑传播；过短会频繁请求、消耗 token。",
      settings.editPropagationDelayMs,
      300,
      10000,
      async (value) => {
        settings.editPropagationDelayMs = value;
        await this.plugin.saveSettings();
      }
    );

    addNumberSetting(
      containerEl,
      "最大文档字数",
      "文档超过该字数时不触发编辑传播，避免一次请求过大。",
      settings.editPropagationMaxDocChars,
      1000,
      40000,
      async (value) => {
        settings.editPropagationMaxDocChars = value;
        await this.plugin.saveSettings();
      }
    );

    new Setting(containerEl)
      .setName("补充指引")
      .setDesc(
        "追加给模型的领域提示（可选），例如术语约定、人名统一规则等。JSON 输出格式与核心规则由插件锁定，此处只作补充参考。"
      )
      .addTextArea((text) => {
        text.inputEl.rows = 4;
        text.inputEl.addClass("ai-autocomplete-prompt-editor");
        text.setPlaceholder(
          "例：这是一篇深度学习笔记，注意 SiLU / GELU / Swish 等激活函数名；人名统一使用全名。"
        );
        text
          .setValue(settings.editPropagationExtraGuidance)
          .onChange(async (value) => {
            settings.editPropagationExtraGuidance = value;
            await this.plugin.saveSettings();
          });
      });

    containerEl.createEl("h3", { text: "快捷键" });

    addShortcutSetting(
      containerEl,
      this.plugin,
      "采纳建议",
      "有补全建议时插入 ghost text。",
      "acceptShortcut"
    );
    addShortcutSetting(
      containerEl,
      this.plugin,
      "取消建议",
      "有补全建议时将其隐藏。",
      "dismissShortcut"
    );
    addShortcutSetting(
      containerEl,
      this.plugin,
      "重新生成",
      "丢弃当前建议并立即重新请求。",
      "regenerateShortcut"
    );
    addShortcutSetting(
      containerEl,
      this.plugin,
      "下一个候选",
      "多候选时切换到下一个建议。",
      "nextCandidateShortcut"
    );
    addShortcutSetting(
      containerEl,
      this.plugin,
      "上一个候选",
      "多候选时切换到上一个建议。",
      "prevCandidateShortcut"
    );

    new Setting(containerEl)
      .setName("代码块中启用")
      .setDesc("默认关闭，开启后允许在 fenced code block 中补全。")
      .addToggle((toggle) =>
        toggle
          .setValue(settings.enableInCodeBlock)
          .onChange(async (value) => {
            settings.enableInCodeBlock = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Markdown 表格中启用")
      .setDesc("默认关闭，表格中的长文本建议可能影响可读性。")
      .addToggle((toggle) =>
        toggle.setValue(settings.enableInTable).onChange(async (value) => {
          settings.enableInTable = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("列表中启用")
      .setDesc("让模型延续当前列表结构。")
      .addToggle((toggle) =>
        toggle.setValue(settings.enableInList).onChange(async (value) => {
          settings.enableInList = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("编辑器失焦时隐藏")
      .setDesc("切换到其他面板时清除当前建议。")
      .addToggle((toggle) =>
        toggle.setValue(settings.hideOnBlur).onChange(async (value) => {
          settings.hideOnBlur = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("显示状态栏")
      .setDesc("在状态栏显示自动补全开关和请求状态。")
      .addToggle((toggle) =>
        toggle.setValue(settings.showStatusBar).onChange(async (value) => {
          settings.showStatusBar = value;
          await this.plugin.saveSettings();
        })
      );
  }
}

function getNewTemplateName(existingCount: number): string {
  return `自定义提示词 ${existingCount + 1}`;
}

function populateModelDropdown(
  dropdown: DropdownComponent,
  availableModels: string[],
  currentModel: string
): void {
  dropdown.selectEl.replaceChildren();

  if (availableModels.length === 0) {
    if (currentModel) {
      dropdown.addOption(currentModel, currentModel);
      dropdown.setValue(currentModel);
    } else {
      dropdown.addOption("", "请先获取模型");
      dropdown.setValue("");
    }
    return;
  }

  dropdown.addOption("", "请选择模型");
  const placeholder = dropdown.selectEl.querySelector(
    'option[value=""]'
  );
  if (placeholder instanceof HTMLOptionElement) {
    placeholder.disabled = true;
  }
  for (const model of availableModels) {
    dropdown.addOption(model, model);
  }
  dropdown.setValue(
    availableModels.includes(currentModel) ? currentModel : ""
  );
}

function addNumberSetting(
  containerEl: HTMLElement,
  name: string,
  description: string,
  currentValue: number,
  min: number,
  max: number,
  onChange: (value: number) => Promise<void>
): void {
  new Setting(containerEl)
    .setName(name)
    .setDesc(description)
    .addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = String(min);
      text.inputEl.max = String(max);
      text.setValue(String(currentValue)).onChange(async (raw) => {
        const value = Number(raw);
        if (!Number.isFinite(value)) {
          return;
        }

        await onChange(Math.min(max, Math.max(min, Math.round(value))));
      });
    });
}

function addShortcutSetting(
  containerEl: HTMLElement,
  plugin: AutocompletePlugin,
  name: string,
  description: string,
  settingKey: ShortcutSettingKey
): void {
  const setting = new Setting(containerEl)
    .setName(name)
    .setDesc(`${description} 聚焦输入框后直接按下新快捷键，留空则禁用。`);

  setting.addText((text) => {
    const input = text.inputEl;
    input.readOnly = true;
    input.addClass("ai-autocomplete-shortcut-input");
    text
      .setPlaceholder("未设置")
      .setValue(
        formatShortcutForDisplay(
          plugin.settings[settingKey],
          Platform.isMacOS
        )
      );

    input.addEventListener("focus", () => input.select());
    input.addEventListener("keydown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const shortcut = eventToShortcut(event);
      if (!shortcut) {
        return;
      }
      if (hasShortcutConflict(plugin.settings, settingKey, shortcut)) {
        new Notice(
          `快捷键 ${formatShortcutForDisplay(shortcut, Platform.isMacOS)} 已被其他补全操作使用。`
        );
        return;
      }

      plugin.settings[settingKey] = shortcut;
      text.setValue(
        formatShortcutForDisplay(shortcut, Platform.isMacOS)
      );
      void plugin.saveSettings();
    });
  });

  setting.addButton((button) =>
    button.setButtonText("清除").onClick(async () => {
      plugin.settings[settingKey] = "";
      await plugin.saveSettings();
      const input = setting.controlEl.querySelector("input");
      if (input instanceof HTMLInputElement) {
        input.value = "";
      }
    })
  );

  setting.addButton((button) =>
    button.setButtonText("恢复默认").onClick(async () => {
      const shortcut = DEFAULT_SHORTCUTS[settingKey];
      if (hasShortcutConflict(plugin.settings, settingKey, shortcut)) {
        new Notice(
          `默认快捷键 ${formatShortcutForDisplay(shortcut, Platform.isMacOS)} 已被其他补全操作使用。`
        );
        return;
      }

      plugin.settings[settingKey] = shortcut;
      await plugin.saveSettings();
      const input = setting.controlEl.querySelector("input");
      if (input instanceof HTMLInputElement) {
        input.value = formatShortcutForDisplay(
          shortcut,
          Platform.isMacOS
        );
      }
    })
  );
}
