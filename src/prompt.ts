import type {
  AutocompleteSettings,
  CompletionRequestContext,
  MiddleCompletionLength
} from "./types";
import { DEFAULT_PROMPT_TEMPLATE } from "./prompt-templates";

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

const LENGTH_INSTRUCTIONS = {
  sentence: "补全一句自然、简洁的话，通常不超过 60 个中文字符。",
  paragraph: "补全一个短段落，通常为 80 到 180 个中文字符。",
  long: "补全一个较长但连贯的段落，通常为 200 到 400 个中文字符。"
} as const;

const MIDDLE_LENGTH_INSTRUCTIONS = {
  phrase: "只补全缺失的短语，保持单行，通常不超过 20 个中文字符。",
  sentence: "补全一句简洁的话，保持单行，通常不超过 60 个中文字符。",
  paragraph: "补全一个短段落，最多一个段落，通常为 80 到 180 个中文字符。"
} as const;

export function getMaxTokens(
  settings: AutocompleteSettings,
  middleLength?: MiddleCompletionLength
): number {
  if (settings.maxTokensOverride !== null) {
    return settings.maxTokensOverride;
  }

  if (middleLength) {
    switch (middleLength) {
      case "phrase":
        return 40;
      case "sentence":
        return 80;
      case "paragraph":
        return 200;
    }
  }

  switch (settings.completionLength) {
    case "sentence":
      return 80;
    case "paragraph":
      return 200;
    case "long":
      return 450;
  }
}

export interface FimPrompt {
  prefix: string;
  suffix: string;
}

export function buildContextPreamble(
  context: CompletionRequestContext,
  settings: AutocompleteSettings
): string[] {
  const lines: string[] = [];

  if (settings.enableOutlineContext) {
    if (context.frontmatter) {
      lines.push("笔记属性：", context.frontmatter, "");
    }
    if (context.outline.length > 0) {
      lines.push("笔记大纲：", context.outline.join("\n"), "");
    }
  }

  if (settings.enableStyleSamples && context.styleSamples.length > 0) {
    lines.push(
      "作者风格示例（仅供模仿语气、用词和句式，不要复述其内容）：",
      ...context.styleSamples.map((sample) => `- ${sample}`),
      ""
    );
  }

  return lines;
}

export function buildMessages(
  context: CompletionRequestContext,
  settings: AutocompleteSettings
): ChatMessage[] {
  const formatHints = [
    context.inList ? "当前位于 Markdown 列表中，请保持列表格式。" : "",
    context.inQuote ? "当前位于 Markdown 引用中，请保持引用格式。" : "",
    context.inCodeBlock ? "当前位于代码块中，请延续代码风格。" : ""
  ].filter(Boolean);
  const selectedTemplate = settings.promptTemplates.find(
    (template) => template.id === settings.activePromptTemplateId
  );
  const corePrompt =
    selectedTemplate?.prompt.trim() || DEFAULT_PROMPT_TEMPLATE.prompt;
  const lengthInstruction = context.isMiddleCompletion
    ? MIDDLE_LENGTH_INSTRUCTIONS[settings.middleCompletionLength]
    : LENGTH_INSTRUCTIONS[settings.completionLength];
  const middleInstruction = context.isMiddleCompletion
    ? "这是文本中间补全。只生成连接光标前后内容所缺失的文本，不要改写或重复光标后的已有内容。"
    : "";

  return [
    {
      role: "system",
      content: [
        corePrompt,
        middleInstruction,
        lengthInstruction,
        ...formatHints
      ].filter(Boolean).join("\n")
    },
    {
      role: "user",
      content: [
        `文件：${context.filePath || "未命名笔记"}`,
        `标题层级：${context.headingChain.join(" > ") || "无"}`,
        "",
        ...buildContextPreamble(context, settings),
        "光标前内容：",
        "<before>",
        context.before,
        "</before>",
        "",
        "光标后内容：",
        "<after>",
        context.after,
        "</after>",
        "",
        "请只输出应插入光标位置的后续文本。"
      ].join("\n")
    }
  ];
}

export function buildFimPrompt(
  context: CompletionRequestContext,
  settings: AutocompleteSettings
): FimPrompt {
  const preamble = buildContextPreamble(context, settings);
  // FIM endpoints take a raw prefix/suffix and fill the gap between them.
  // Inject the outline/style context as a leading HTML comment so it
  // conditions the model without becoming part of the rendered note.
  const prefix = preamble.length > 0
    ? `<!--\n${preamble.join("\n").trim()}\n-->\n${context.before}`
    : context.before;

  return { prefix, suffix: context.after };
}

export function cleanCompletion(
  raw: string,
  before: string,
  after = "",
  middleLength?: MiddleCompletionLength
): string {
  let text = raw.trim();

  text = text.replace(/^```(?:markdown|md|text)?\s*/i, "").replace(/\s*```$/, "");
  text = text.replace(/^<!--[\s\S]*?-->\s*/, "").replace(/^-->\s*/, "");
  text = text.replace(/^(?:补全|续写|建议)[：:]\s*/u, "");

  if (
    text.length >= 2 &&
    ((text.startsWith("\"") && text.endsWith("\"")) ||
      (text.startsWith("“") && text.endsWith("”")))
  ) {
    text = text.slice(1, -1).trim();
  }

  if (!text) {
    return "";
  }

  const tail = before.slice(-120).trim();
  if (tail && text.startsWith(tail)) {
    text = text.slice(tail.length).trimStart();
  }

  if (middleLength) {
    text = constrainMiddleCompletion(text, middleLength);
    text = removeRightContextOverlap(text, after);
  }

  return text;
}

function constrainMiddleCompletion(
  text: string,
  length: MiddleCompletionLength
): string {
  if (length === "phrase" || length === "sentence") {
    return text.replace(/\s*\n+\s*/g, " ").trim();
  }

  return text.split(/\n\s*\n/, 1)[0].trim();
}

function removeRightContextOverlap(text: string, after: string): string {
  const rightContext = after.trimStart();
  const maxOverlap = Math.min(text.length, rightContext.length, 200);

  for (let length = maxOverlap; length >= 1; length -= 1) {
    const overlap = rightContext.slice(0, length);
    if (!text.endsWith(overlap) || !isMeaningfulOverlap(overlap)) {
      continue;
    }

    return text.slice(0, -length).trimEnd();
  }

  return text;
}

function isMeaningfulOverlap(value: string): boolean {
  if (value.length >= 4) {
    return true;
  }

  if (value.length >= 2 && /[\u3400-\u9fff]/u.test(value)) {
    return true;
  }

  return value.length === 1 && /[，。！？；：、,.!?;:]/u.test(value);
}
