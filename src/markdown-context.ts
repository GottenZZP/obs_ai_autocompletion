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
  const line = state.doc.lineAt(cursor);
  const currentLine = line.text;
  const linePrefix = state.sliceDoc(line.from, cursor);

  return {
    before,
    after,
    headingChain: getHeadingChain(beforeFromStart),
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
