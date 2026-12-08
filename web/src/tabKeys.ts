/**
 * エディタのタブの操作のキー（VS Code と同じ）。アプリのウィンドウで開くと、Ctrl+W・Ctrl+Tab・Ctrl+PageUp/Down もページに届く。
 * Windows（会社PC）と Mac でキーが違うものは VS Code の既定に合わせる。
 */
export type TabAction =
  | { t: "close" }
  | { t: "reopen" }
  | { t: "closeAll" }
  | { t: "cycle"; dir: 1 | -1 }
  | { t: "recent"; dir: 1 | -1 }
  | { t: "nth"; n: number }
  | { t: "shift"; dir: 1 | -1 }
  | { t: "side"; dir: 1 | -1 }
  | { t: "home" }
  | { t: "chord" };

type Key = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** Ctrl/⌘+K を押した時刻（続けて押すキーを2秒待つ） */
export const chord = { at: 0 };
export const chordPending = () => Date.now() - chord.at < 2000;

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const dirOf = (k: string): 1 | -1 | 0 => (k === "PageDown" || k === "ArrowRight" ? 1 : k === "PageUp" || k === "ArrowLeft" ? -1 : 0);
const digit = (e: Key) => (/^Digit[0-9]$/.test(e.code) ? Number(e.code.slice(5)) : /^[0-9]$/.test(e.key) ? Number(e.key) : -1);

/**
 * キーからタブの操作を決める。chord は Ctrl/⌘+K を押した直後か。
 * inTerm はターミナルの中で押したか（シェルで使う Ctrl+W・Ctrl+K・Alt+数字は横取りしない）。
 */
export function tabAction(e: Key, mac: boolean, chord = false, inTerm = false): TabAction | null {
  const mod = mac ? e.metaKey : e.ctrlKey;
  const k = e.key;
  const lower = k.length === 1 ? k.toLowerCase() : k;
  const d = dirOf(k);
  if (chord) {
    // Ctrl/⌘+K のあと：Ctrl/⌘+W ですべて閉じる、⇧⌘←/→ でタブを動かす（Mac）
    if (mod && !e.shiftKey && !e.altKey && (lower === "w" || e.code === "KeyW")) return { t: "closeAll" };
    if (mod && e.shiftKey && !e.altKey && (k === "ArrowLeft" || k === "ArrowRight")) return { t: "shift", dir: d as 1 | -1 };
    return null;
  }
  // ホームを出す：Ctrl/⌘+Shift+H（Windows は Alt+Home も）。ターミナルの中でも使う
  if (lower === "h" || e.code === "KeyH") {
    if ((mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && e.shiftKey && !e.altKey) return { t: "home" };
  }
  if (!mac && k === "Home" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return { t: "home" };
  // Ctrl+Tab・Ctrl+Shift+Tab：最近表示した順（Mac も ⌃Tab）
  if (k === "Tab" && e.ctrlKey && !e.altKey && !e.metaKey) return { t: "recent", dir: e.shiftKey ? -1 : 1 };
  // Ctrl+PageUp/Down：隣のタブ。Ctrl+Shift+PageUp/Down：タブを動かす
  if ((k === "PageUp" || k === "PageDown") && e.ctrlKey && !e.altKey && !e.metaKey)
    return e.shiftKey ? { t: "shift", dir: d as 1 | -1 } : { t: "cycle", dir: d as 1 | -1 };
  if (mac) {
    if (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) return { t: "cycle", dir: d as 1 | -1 };
    if (e.metaKey && e.ctrlKey && !e.altKey && !e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) return { t: "side", dir: d as 1 | -1 };
    const n = digit(e);
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && n >= 0) return { t: "nth", n: n === 0 ? 99 : n === 9 ? 99 : n };
  } else {
    if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && (k === "ArrowLeft" || k === "ArrowRight")) return { t: "side", dir: d as 1 | -1 };
    const n = digit(e);
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && n >= 0 && !inTerm) return { t: "nth", n: n === 0 ? 99 : n === 9 ? 99 : n };
    if (k === "F4" && e.ctrlKey && !e.altKey && !e.shiftKey) return { t: "close" };
  }
  if (!mod || e.altKey) return null;
  const shellKey = inTerm && !mac; // Windows のターミナルでは Ctrl+W・Ctrl+K はシェルに渡す
  if ((lower === "w" || e.code === "KeyW") && !e.shiftKey && !shellKey) return { t: "close" };
  if ((lower === "t" || e.code === "KeyT") && e.shiftKey) return { t: "reopen" };
  if ((lower === "k" || e.code === "KeyK") && !e.shiftKey && !shellKey) return { t: "chord" };
  return null;
}
