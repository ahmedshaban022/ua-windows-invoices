/** The keyboard shortcuts of the application. */
import { useEffect, useRef } from "react";

export type Shortcut = "new" | "save" | "print" | "addLine";

/**
 * The key of each shortcut, always together with Ctrl.
 *
 * These are physical keys (`event.code`), not letters: with the Arabic layout
 * active the S key types "س", and the shortcut has to work all the same.
 */
const KEYS: Record<string, Shortcut> = {
  KeyN: "new",
  KeyS: "save",
  KeyP: "print",
  Enter: "addLine",
  NumpadEnter: "addLine",
};

/** The shortcut a key press stands for, or `null`. */
export function matchShortcut(
  event: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): Shortcut | null {
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return null;
  return KEYS[event.code] ?? null;
}

/**
 * Run a handler when its shortcut is pressed.
 *
 * Nothing runs while a dialog is open, because the screen behind it is not the
 * one the user is working in.
 */
export function useShortcuts(handlers: Partial<Record<Shortcut, () => void>>) {
  // The handlers are new on every render; the ref keeps one listener for all.
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = matchShortcut(event);
      if (!shortcut) return;
      // Also when this screen has no use for it: the webview would otherwise
      // print or save the page of the application itself.
      event.preventDefault();
      if (event.repeat || document.querySelector('[role="dialog"]')) return;
      latest.current[shortcut]?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
