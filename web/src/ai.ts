/** AI の作業状況を画面全体で共有する（右の「AI の作業」パネル、セッションのタブの印、上部のボタン）。 */
import { useEffect, useState } from "preact/hooks";
import { aiApi, type AiItem } from "./api";
import { events } from "./events";

type Listener = (s: AiItem[]) => void;
let current: AiItem[] = [];
const listeners = new Set<Listener>();
let started = false;
let timer: number | undefined;

export function refreshAi() {
  clearTimeout(timer);
  // フックはまとまって届くので、少し待ってから読む
  timer = window.setTimeout(
    () =>
      aiApi.status().then((s) => {
        current = s;
        listeners.forEach((l) => l(s));
      }, () => undefined),
    150,
  );
}

function start() {
  if (started) return;
  started = true;
  refreshAi();
  events.on((ev) => (ev.type === "ai" || ev.type === "sessions" || ev.type === "child-done") && refreshAi());
  events.onState((c) => c && refreshAi());
  setInterval(refreshAi, 15000); // AI のプロセスが起動・終了したことを拾う
}

export function useAi(): AiItem[] {
  const [s, set] = useState(current);
  useEffect(() => {
    start();
    listeners.add(set);
    return () => void listeners.delete(set);
  }, []);
  return s;
}

export const STATE_LABEL = { running: "応答中", waiting: "許可待ち", idle: "入力待ち", stopped: "未起動" } as const;

/** 経過時間（分・時間） */
export function elapsed(since: number | null, now: number): string {
  if (!since) return "";
  const m = Math.max(0, Math.floor((now - since * 1000) / 60000));
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60}分`;
}
