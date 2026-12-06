/** 作業記録の、画面だけに持つ状態（割り込みの戻る先と中断中の一覧）。ステータスバーと「今日の時間」で共有し、localStorage に覚える。 */
import { useEffect, useState } from "preact/hooks";
import type { StartInput } from "./worklog";

/** 中断中の作業 */
export type Paused = StartInput & { at: string; day?: string };
/** 割り込みの間の「戻る先」（メインの作業。1つだけ） */
export type Main = StartInput & { at: string; day: string; note: string };
type State = { main: Main | null; paused: Paused[] };

const MAIN_KEY = "wikidash.main";
const PAUSED_KEY = "wikidash.paused";

function read<T>(key: string, fallback: T, ok: (v: unknown) => boolean): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return ok(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

let state: State = {
  main: read<Main | null>(MAIN_KEY, null, (v) => !!v && typeof (v as Main).title === "string"),
  paused: read<Paused[]>(PAUSED_KEY, [], Array.isArray),
};
const listeners = new Set<(s: State) => void>();

function save() {
  try {
    if (state.main) localStorage.setItem(MAIN_KEY, JSON.stringify(state.main));
    else localStorage.removeItem(MAIN_KEY);
    localStorage.setItem(PAUSED_KEY, JSON.stringify(state.paused));
  } catch {
    /* 覚えられない環境では今の画面だけ */
  }
}

export function setMain(main: Main | null) {
  state = { ...state, main };
  save();
  listeners.forEach((l) => l(state));
}

export function setPaused(change: (ps: Paused[]) => Paused[]) {
  state = { ...state, paused: change(state.paused) };
  save();
  listeners.forEach((l) => l(state));
}

export function useWorkState(): State {
  const [s, set] = useState(state);
  useEffect(() => {
    listeners.add(set);
    set(state);
    return () => void listeners.delete(set);
  }, []);
  return s;
}
