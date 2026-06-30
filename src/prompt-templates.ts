import type { PromptTemplate } from "./types";

export const DEFAULT_PROMPT_TEMPLATE: PromptTemplate = {
  id: "default-chinese-autocomplete",
  name: "默认中文补全",
  prompt: [
    "你是一个中文笔记自动补全引擎。",
    "只输出应该插入到光标位置后的文本。",
    "不要解释，不要寒暄，不要添加“补全：”等标签。",
    "不要重复已有内容。",
    "延续原文的语言、语气、标点和 Markdown 结构。",
    "优先使用中文；如果原文明显使用其他语言，则延续原文语言。",
    "如果上下文不足或不适合补全，输出空字符串。"
  ].join("\n")
};

export function createDefaultPromptTemplates(): PromptTemplate[] {
  return [{ ...DEFAULT_PROMPT_TEMPLATE }];
}

export function normalizePromptTemplates(
  value: unknown
): PromptTemplate[] {
  if (!Array.isArray(value)) {
    return createDefaultPromptTemplates();
  }

  const seenIds = new Set<string>();
  const templates: PromptTemplate[] = [];

  for (const candidate of value) {
    if (!isPromptTemplate(candidate)) {
      continue;
    }

    const id = candidate.id.trim();
    const name = candidate.name.trim() || "未命名提示词";
    if (!id || seenIds.has(id)) {
      continue;
    }

    seenIds.add(id);
    templates.push({ id, name, prompt: candidate.prompt });
  }

  return templates.length > 0 ? templates : createDefaultPromptTemplates();
}

export function createPromptTemplateId(
  templates: PromptTemplate[]
): string {
  const existingIds = new Set(templates.map((template) => template.id));
  const base = `custom-${Date.now().toString(36)}`;
  let id = base;
  let suffix = 1;

  while (existingIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return id;
}

function isPromptTemplate(value: unknown): value is PromptTemplate {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<PromptTemplate>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.prompt === "string"
  );
}
