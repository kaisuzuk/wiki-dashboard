import type { ServerEvent } from "./api";

type Listener = (e: ServerEvent) => void;
type StateListener = (connected: boolean) => void;

/** サーバーからの通知（SSE）。切れたら EventSource が自動で再接続する。 */
export class EventStream {
  private source: EventSource | null = null;
  private listeners = new Set<Listener>();
  private stateListeners = new Set<StateListener>();
  connected = false;

  start() {
    if (this.source) return;
    const s = new EventSource("/api/events");
    s.onopen = () => this.setState(true);
    s.onerror = () => this.setState(false);
    s.onmessage = (m) => {
      const ev = JSON.parse(m.data) as ServerEvent;
      this.listeners.forEach((l) => l(ev));
    };
    this.source = s;
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onState(l: StateListener) {
    this.stateListeners.add(l);
    return () => this.stateListeners.delete(l);
  }

  private setState(c: boolean) {
    if (c === this.connected) return;
    this.connected = c;
    this.stateListeners.forEach((l) => l(c));
  }
}

export const events = new EventStream();
