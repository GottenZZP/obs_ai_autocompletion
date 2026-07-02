import type { EditorState } from "@codemirror/state";
import type { MarkdownContext } from "./types";

export function analyzeMarkdownContext(
  state: EditorState,
  cursor: number,
  maxContextChars: number
): MarkdownContext {
  const docLength = state.doc.length;
  const beforeStart = Math.max(0, cursor - maxContextChars);
  const before = state.sliceDoc(beforeStart, cursor);
  const after = state.sliceDoc(cursor, Math.min(docLength, cursor + 500));
  const beforeFromStart = state.sliceDoc(0, cursor);
  const fullDoc = state.sliceDoc(0, docLength);
  const line = state.doc.lineAt(cursor);
  const currentLine = line.text;
  const linePrefix = state.sliceDoc(line.from, cursor);

  return {
    before,
    after,
    headingChain: getHeadingChain(beforeFromStart),
    outline: getOutline(fullDoc),
    frontmatter: getFrontmatter(fullDoc),
    styleSamples: getStyleSamples(state.sliceDoc(0, beforeStart)),
    currentLine,
    linePrefix,
    inFrontmatter: isInsideFrontmatter(beforeFromStart),
    inCodeBlock: isInsideCodeFence(beforeFromStart),
    inTable: isInsideTable(state, line.number),
    inList: /^\s*(?:[-*+]|\d+[.)])\s+/.test(currentLine),
    inQuote: /^\s*>\s?/.test(currentLine)
  };
}

function isInsideFrontmatter(before: string): boolean {
  if (!before.startsWith("---\n") && before !== "---") {
    return false;
  }

  return !/^---\s*$/m.test(before.slice(4));
}

function isInsideCodeFence(before: string): boolean {
  const lines = before.split("\n");
  let activeFence: "```" | "~~~" | null = null;

  for (const line of lines) {
    const match = line.match(/^\s*(```|~~~)/);
    if (!match) {
      continue;
    }

    const fence = match[1] as "```" | "~~~";
    if (activeFence === null) {
      activeFence = fence;
    } else if (activeFence === fence) {
      activeFence = null;
    }
  }

  return activeFence !== null;
}

function isInsideTable(state: EditorState, lineNumber: number): boolean {
  const current = state.doc.line(lineNumber).text;
  if (!current.includes("|")) {
    return false;
  }

  const nearby = [lineNumber - 1, lineNumber, lineNumber + 1]
    .filter((number) => number >= 1 && number <= state.doc.lines)
    .map((number) => state.doc.line(number).text);

  return nearby.some((line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
  );
}

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function getOutline(doc: string): string[] {
  const outline: string[] = [];

  for (const line of doc.split("\n")) {
    const match = line.match(HEADING_PATTERN);
    if (!match) {
      continue;
    }

    outline.push(`${"#".repeat(match[1].length)} ${match[2].trim()}`);
    if (outline.length >= 40) {
      break;
    }
  }

  return outline;
}

function getFrontmatter(doc: string): string {
  if (!doc.startsWith("---\n")) {
    return "";
  }

  const end = doc.indexOf("\n---", 4);
  if (end === -1) {
    return "";
  }

  return doc.slice(4, end).trim().slice(0, 600);
}

function getStyleSamples(before: string): string[] {
  const blocks = before
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter(isStyleSample);

  return blocks.slice(-3);
}

function isStyleSample(block: string): boolean {
  if (block.length < 20 || block.length > 240) {
    return false;
  }

  // Skip structural lines: headings, lists, quotes, tables, code fences.
  return !/^(#{1,6}\s|\s*(?:[-*+]|\d+[.)])\s|>|\||```|~~~)/.test(block);
}

function getHeadingChain(before: string): string[] {
  const headings: string[] = [];

  for (const line of before.split("\n")) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) {
      continue;
    }

    const level = match[1].length;
    headings.length = level - 1;
    headings[level - 1] = match[2].trim();
  }

  return headings.filter(Boolean);
}
