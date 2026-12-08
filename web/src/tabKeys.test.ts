import { describe, expect, it } from "vitest";
import { tabAction } from "./tabKeys";

const k = (key: string, m: Partial<KeyboardEvent> = {}) =>
  ({ key, code: m.code ?? "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...m }) as KeyboardEvent;

describe("タブの操作のキー", () => {
  it("Ctrl/⌘+Shift+H と Windows の Alt+Home でホームを出す（ターミナルの中でも）", () => {
    expect(tabAction(k("H", { ctrlKey: true, shiftKey: true, code: "KeyH" }), false)).toEqual({ t: "home" });
    expect(tabAction(k("H", { ctrlKey: true, shiftKey: true, code: "KeyH" }), false, false, true)).toEqual({ t: "home" });
    expect(tabAction(k("H", { metaKey: true, shiftKey: true, code: "KeyH" }), true)).toEqual({ t: "home" });
    expect(tabAction(k("Home", { altKey: true }), false)).toEqual({ t: "home" });
    expect(tabAction(k("h", { ctrlKey: true, code: "KeyH" }), false)).toBeNull();
    expect(tabAction(k("H", { ctrlKey: true, shiftKey: true, code: "KeyH" }), true)).toBeNull();
  });
  it("Windows：Ctrl+W・Ctrl+F4 で閉じ、Ctrl+Shift+T で開き直す", () => {
    expect(tabAction(k("w", { ctrlKey: true }), false)).toEqual({ t: "close" });
    expect(tabAction(k("F4", { ctrlKey: true }), false)).toEqual({ t: "close" });
    expect(tabAction(k("T", { ctrlKey: true, shiftKey: true }), false)).toEqual({ t: "reopen" });
  });
  it("Mac：⌘W で閉じ、Ctrl+W は閉じない", () => {
    expect(tabAction(k("w", { metaKey: true }), true)).toEqual({ t: "close" });
    expect(tabAction(k("w", { ctrlKey: true }), true)).toBeNull();
  });
  it("隣のタブ・最近のタブ・タブを動かす", () => {
    expect(tabAction(k("PageDown", { ctrlKey: true }), false)).toEqual({ t: "cycle", dir: 1 });
    expect(tabAction(k("PageUp", { ctrlKey: true, shiftKey: true }), false)).toEqual({ t: "shift", dir: -1 });
    expect(tabAction(k("ArrowLeft", { metaKey: true, altKey: true }), true)).toEqual({ t: "cycle", dir: -1 });
    expect(tabAction(k("Tab", { ctrlKey: true }), true)).toEqual({ t: "recent", dir: 1 });
    expect(tabAction(k("Tab", { ctrlKey: true, shiftKey: true }), false)).toEqual({ t: "recent", dir: -1 });
  });
  it("N 番目のタブ：Windows は Alt+数字、Mac は ⌃数字。9 と 0 は最後", () => {
    expect(tabAction(k("2", { altKey: true, code: "Digit2" }), false)).toEqual({ t: "nth", n: 2 });
    expect(tabAction(k("9", { altKey: true, code: "Digit9" }), false)).toEqual({ t: "nth", n: 99 });
    expect(tabAction(k("3", { ctrlKey: true, code: "Digit3" }), true)).toEqual({ t: "nth", n: 3 });
    // Ctrl+1・2 はグループの切り替えに使う
    expect(tabAction(k("1", { ctrlKey: true, code: "Digit1" }), false)).toBeNull();
  });
  it("隣のグループへ移す：Windows は Ctrl+Alt+←→、Mac は ⌃⌘←→", () => {
    expect(tabAction(k("ArrowRight", { ctrlKey: true, altKey: true }), false)).toEqual({ t: "side", dir: 1 });
    expect(tabAction(k("ArrowLeft", { ctrlKey: true, metaKey: true }), true)).toEqual({ t: "side", dir: -1 });
  });
  it("Ctrl/⌘+K のあとの Ctrl/⌘+W ですべて閉じる", () => {
    expect(tabAction(k("k", { ctrlKey: true }), false)).toEqual({ t: "chord" });
    expect(tabAction(k("w", { ctrlKey: true }), false, true)).toEqual({ t: "closeAll" });
    expect(tabAction(k("ArrowRight", { metaKey: true, shiftKey: true }), true, true)).toEqual({ t: "shift", dir: 1 });
    expect(tabAction(k("x", { ctrlKey: true }), false, true)).toBeNull();
  });
  it("Windows のターミナルでは Ctrl+W・Ctrl+K・Alt+数字をシェルに渡す", () => {
    expect(tabAction(k("w", { ctrlKey: true }), false, false, true)).toBeNull();
    expect(tabAction(k("k", { ctrlKey: true }), false, false, true)).toBeNull();
    expect(tabAction(k("1", { altKey: true, code: "Digit1" }), false, false, true)).toBeNull();
    expect(tabAction(k("PageDown", { ctrlKey: true }), false, false, true)).toEqual({ t: "cycle", dir: 1 });
    expect(tabAction(k("w", { metaKey: true }), true, false, true)).toEqual({ t: "close" });
  });
});
