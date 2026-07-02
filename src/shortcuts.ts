import type { AutocompleteSettings } from "./types";

export type ShortcutSettingKey =
  | "acceptShortcut"
  | "dismissShortcut"
  | "regenerateShortcut"
  | "nextCandidateShortcut"
  | "prevCandidateShortcut";

export const DEFAULT_SHORTCUTS: Record<ShortcutSettingKey, string> = {
  acceptShortcut: "Tab",
  dismissShortcut: "Escape",
  regenerateShortcut: "Shift+Tab",
  nextCandidateShortcut: "Alt+]",
  prevCandidateShortcut: "Alt+["
};

// Punctuation keys whose `event.key` becomes a different glyph when a
// modifier is held (notably Option+[ / Option+] on macOS). Resolve them
// from the physical `event.code` so recording and matching stay stable.
const PUNCTUATION_CODE_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/"
};

export function eventToShortcut(event: KeyboardEvent): string | null {
  const key = normalizeEventKey(event);
  if (!key || isModifierKey(key)) {
    return null;
  }

  const parts: string[] = [];
  if (event.metaKey) {
    parts.push("Mod");
  }
  if (event.ctrlKey) {
    parts.push("Ctrl");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }
  parts.push(key);
  return parts.join("+");
}

export function formatShortcutForDisplay(
  shortcut: string,
  isMacOS: boolean
): string {
  if (!shortcut || !isMacOS) {
    return shortcut;
  }

  return shortcut
    .split("+")
    .map((part) => {
      if (part === "Mod") {
        return "Command";
      }
      if (part === "Alt") {
        return "Option";
      }
      if (part === "Ctrl") {
        return "Control";
      }
      return part;
    })
    .join("+");
}

export function matchesShortcut(
  event: KeyboardEvent,
  shortcut: string
): boolean {
  return Boolean(shortcut) && eventToShortcut(event) === shortcut;
}

export function hasShortcutConflict(
  settings: AutocompleteSettings,
  settingKey: ShortcutSettingKey,
  shortcut: string
): boolean {
  if (!shortcut) {
    return false;
  }

  return (Object.keys(DEFAULT_SHORTCUTS) as ShortcutSettingKey[]).some(
    (key) => key !== settingKey && settings[key] === shortcut
  );
}

function normalizeKey(key: string): string | null {
  if (!key) {
    return null;
  }

  if (key === " ") {
    return "Space";
  }
  if (key === "+") {
    return "Plus";
  }
  if (key === "-") {
    return "Minus";
  }
  if (key === "Esc") {
    return "Escape";
  }
  if (key.length === 1 && /[a-z]/i.test(key)) {
    return key.toUpperCase();
  }

  return key;
}

function normalizeEventKey(event: KeyboardEvent): string | null {
  if (event.metaKey || event.ctrlKey || event.altKey) {
    if (/^Key[A-Z]$/.test(event.code)) {
      return event.code.slice(3);
    }
    if (/^Digit[0-9]$/.test(event.code)) {
      return event.code.slice(5);
    }
    const punctuation = PUNCTUATION_CODE_KEYS[event.code];
    if (punctuation) {
      return punctuation;
    }
  }

  return normalizeKey(event.key);
}

function isModifierKey(key: string): boolean {
  return ["Meta", "Control", "Alt", "Shift"].includes(key);
}
