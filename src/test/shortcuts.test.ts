import { describe, expect, it } from "vitest";

import { matchShortcut } from "../lib/shortcuts";

const press = (code: string, modifiers: Partial<KeyboardEvent> = {}) =>
  matchShortcut({
    code,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
  });

describe("matchShortcut", () => {
  it("knows the shortcuts by their physical key", () => {
    // The code is the same with the Arabic layout, where S types "س".
    expect(press("KeyN")).toBe("new");
    expect(press("KeyS")).toBe("save");
    expect(press("KeyP")).toBe("print");
    expect(press("Enter")).toBe("addLine");
    expect(press("NumpadEnter")).toBe("addLine");
  });

  it("ignores other keys and other modifiers", () => {
    expect(press("KeyA")).toBeNull();
    expect(press("KeyS", { ctrlKey: false })).toBeNull();
    expect(press("KeyS", { shiftKey: true })).toBeNull();
    // AltGr arrives as Ctrl+Alt and types a character.
    expect(press("KeyS", { altKey: true })).toBeNull();
  });
});
