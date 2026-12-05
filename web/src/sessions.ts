/** 子セッションの一覧を画面全体で共有する（上部のセッションタブ、ターミナル、作業記録）。 */
import { useEffect, useState } from "preact/hooks";
import { sessionApi, type SessionsInfo } from "./api";
import { events } from "./events";

type Listener = (s: SessionsInfo | null) => void;
let current: SessionsInfo | null = null;
const listeners = new Set<Listener>();
let started = false;

export function setSessions(s: SessionsInfo) {
  current = s;
  listeners.forEach((l) => l(s));
}

export function refreshSessions() {
  sessionApi.list().then(setSessions, () => undefined);
}

function start() {
  if (started) return;
  started = true;
  refreshSessions();
  events.on((ev) => ev.type === "sessions" && refreshSessions());
  events.onState((c) => c && refreshSessions());
}

export function useSessions(): SessionsInfo | null {
  const [s, set] = useState(current);
  useEffect(() => {
    start();
    listeners.add(set);
    return () => void listeners.delete(set);
  }, []);
  return s;
}
