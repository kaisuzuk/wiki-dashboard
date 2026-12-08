/**
 * 未保存の編集（F-42）。ノートを編集してまだ保存していない内容を、ファイルごとに1つ覚える。
 * タブを切り替えたり画面を読み直したりしても残す（localStorage）。保存・取り消しで消す。
 */
export type Draft = { path: string; start: number; end: number; original: string; text: string; at: number; whole?: boolean };

const KEY = "wikidash.drafts";
type Listener = () => void;

function load(): Record<string, Draft> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

let map: Record<string, Draft> = load();
const listeners = new Set<Listener>();

function commit(next: Record<string, Draft>) {
  map = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* 保存できない環境ではこの画面の間だけ覚える */
  }
  listeners.forEach((l) => l());
}

export const drafts = {
  all: (): Draft[] => Object.values(map).sort((a, b) => b.at - a.at),
  get: (path: string): Draft | undefined => map[path],
  set(d: Omit<Draft, "at">) {
    if (d.text === d.original) return drafts.remove(d.path);
    commit({ ...map, [d.path]: { ...d, at: Date.now() } });
  },
  remove(path: string) {
    if (!(path in map)) return;
    const next = { ...map };
    delete next[path];
    commit(next);
  },
  /** ファイル・フォルダーの名前を変えたとき、その中の下書きを付け替える */
  move(from: string, to: string) {
    const next: Record<string, Draft> = {};
    let moved = false;
    for (const [k, d] of Object.entries(map)) {
      const p = k === from ? to : k.startsWith(`${from}/`) ? to + k.slice(from.length) : k;
      if (p !== k) moved = true;
      next[p] = { ...d, path: p };
    }
    if (moved) commit(next);
  },
  on(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
