/** Git の変更一覧を画面全体で共有する（エクスプローラーの印、アクティビティバーの件数、変更と履歴）。 */
import { gitApi, type GitStatus } from "./api";
import { events } from "./events";

type Listener = (s: GitStatus | null) => void;
let current: GitStatus | null = null;
const listeners = new Set<Listener>();
let timer: number | undefined;
let started = false;

export function refreshGit() {
  gitApi.status().then(
    (s) => {
      current = s;
      listeners.forEach((l) => l(s));
    },
    () => undefined,
  );
}

function start() {
  if (started) return;
  started = true;
  refreshGit();
  events.on((ev) => {
    if (ev.type !== "files" && ev.type !== "git") return;
    clearTimeout(timer);
    timer = window.setTimeout(refreshGit, 400);
  });
  events.onState((c) => c && refreshGit());
}

export const gitStatus = {
  get: () => current,
  on(l: Listener) {
    start();
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

import { useEffect, useState } from "preact/hooks";

export function useGitStatus(): GitStatus | null {
  const [s, set] = useState(gitStatus.get());
  useEffect(() => gitStatus.on(set), []);
  return s;
}
