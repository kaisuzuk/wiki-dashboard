import { useAi } from "../ai";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { termApi, type TermState } from "../api";
import { searchApi, reveal, revealHeading } from "../search";
import { cellText, findLinks, wikiPath, type TermLink } from "../termLinks";
import { chordPending, isMac, tabAction } from "../tabKeys";

const MAC = isMac();

/** 見えているターミナルに入力を移す合図 */
export const TERM_FOCUS = "wikidash:term-focus";

const THEME = {
  background: "#0f1a30",
  foreground: "#e4e9f2",
  cursor: "#f0b44c",
  selectionBackground: "#3a4f7a",
  black: "#1b2540",
  brightBlack: "#5f6b7e",
};

type Props = {
  open: boolean;
  /** どこに置くか：下部パネル（panel）か、エディタのタブ（editor） */
  place: "panel" | "editor";
  height: number;
  active: string | null;
  onActive: (id: string) => void;
  onHeight: (h: number) => void;
  onClose: () => void;
  /** パネルとエディタのタブのあいだで移す（なければ移すボタンを出さない） */
  onMove?: () => void;
  /** 見出しの右に置くボタン（置き場所の切り替えなど） */
  actions?: ComponentChildren;
  /** ターミナルの右に並べるもの（AI の作業） */
  side?: ComponentChildren;
  /** ターミナルに出た Wiki のファイルを開く */
  onOpenFile: (path: string) => void;
};

/** ターミナル：設定ファイルで決めたコマンド（Claude Code・Copilot CLI など）をタブで切り替える。下部パネルかエディタのタブに置く */
export function TerminalPanel({ open, place, height, active, onActive, onHeight, onClose, onMove, actions, side, onOpenFile }: Props) {
  const ai = useAi();
  const [items, setItems] = useState<TermState[]>([]);
  const [wiki, setWiki] = useState("");
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    termApi.list().then((r) => (setItems(r.terminals), setWiki(r.wiki)), () => undefined);
    const onState = (st: TermState) => setItems((list) => list.map((t) => (t.id === st.id ? st : t)));
    stateListeners.add(onState);
    return () => void stateListeners.delete(onState);
  }, []);

  const current = items.find((t) => t.id === active) ?? items[0];
  useEffect(() => setConfirm(false), [current?.id]);
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);

  const drag = (e: PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev: PointerEvent) => onHeight(Math.round(Math.max(140, Math.min(window.innerHeight - 200, startH + startY - ev.clientY))));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const restart = () => {
    if (!current) return;
    if (current.running && !confirm) return setConfirm(true);
    setConfirm(false);
    command(current.id, current.running ? "restart" : "start");
  };

  const inEditor = place === "editor";
  return (
    <section class={`term-panel${inEditor ? " in-editor" : ""}`} style={inEditor ? undefined : { height: `${height}px`, display: open ? undefined : "none" }}>
      {!inEditor && <div class="term-grip" onPointerDown={drag} title="ドラッグで高さを変える" />}
      <div class="term-main">
        <header class="term-head">
          <nav class="term-tabs">
            {items.map((t) => (
              <button key={t.id} class={`term-tab${t.id === current?.id ? " on" : ""}`} onClick={() => onActive(t.id)}>
                <span class={`term-dot ${dot(t)}`} />
                {t.name}
                {ai.find((a) => a.term === t.id && a.state === "waiting") ? (
                  <span class="term-ai waiting">許可待ち</span>
                ) : ai.find((a) => a.term === t.id && a.state === "running") ? (
                  <span class="term-ai">応答中</span>
                ) : null}
              </button>
            ))}
          </nav>
          <span class="fill" />
          {current && <span class="term-status">{statusText(current)}</span>}
          {current?.available && (
            <button class={`term-btn${confirm ? " warn" : ""}`} onClick={restart}>
              {current.running ? (confirm ? "もう一度押すと終了して起動し直す" : "起動し直す") : "起動する"}
            </button>
          )}
          {onMove && <button class="term-btn icon" onClick={onMove} title={inEditor ? "パネルに戻す" : "エディタに移す"} aria-label={inEditor ? "パネルに戻す" : "エディタに移す"}>
            {inEditor ? TO_PANEL : TO_EDITOR}
          </button>}
          {actions}
          {!inEditor && (
            <button class="term-btn" onClick={onClose} title="Ctrl+`">
              閉じる
            </button>
          )}
        </header>
        <div class="term-body">
          {open && current && <TermView key={current.id} state={current} wiki={wiki} onOpenFile={onOpenFile} />}
          {items.length === 0 && <p class="term-note">ターミナルの設定を読み込めない。サーバーにつながっているか確かめる。</p>}
        </div>
      </div>
      {side}
    </section>
  );
}

/** エディタに移す（下の枠から上の大きい枠へ） */
const TO_EDITOR = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
    <path d="M8 11.5v-6M5.5 8 8 5.5 10.5 8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);
/** パネルに戻す（下の枠へ） */
const TO_PANEL = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
    <path d="M1.5 9.5h13" stroke="currentColor" stroke-width="1.3" />
    <path d="M8 3.8v3.8M6 5.8l2 2 2-2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

function dot(t: TermState) {
  if (!t.available) return "missing";
  return t.running ? "run" : "stop";
}

function statusText(t: TermState) {
  if (!t.available) return `${t.command} が見つからない`;
  if (t.running) return "動作中";
  if (t.error) return `起動できない（${t.error}）`;
  if (t.started) return `終了（コード ${t.exitCode ?? "不明"}）`;
  return "未起動";
}

type ViewProps = {
  state: TermState;
  wiki: string;
  onOpenFile: (path: string) => void;
};

/** Wiki のファイルの一覧（ターミナルのリンクに使う。15秒たったら取り直す） */
let known: { at: number; files: Promise<Set<string>> } | null = null;
function wikiFiles(): Promise<Set<string>> {
  if (!known || Date.now() - known.at > 15_000) {
    known = { at: Date.now(), files: searchApi.files("wiki").then((f) => new Set(f), () => new Set()) };
  }
  return known.files;
}

/**
 * ターミナルの中身（xterm と WebSocket）。ターミナルごとに1つ作り、画面から外しても持ち続ける。
 * パネルとエディタのタブのあいだで移したり、タブを切り替えたりしても、つなぎ直さずに同じものを付け替える。
 */
type Session = {
  el: HTMLDivElement;
  term: Terminal;
  fit: () => void;
  send: (msg: object) => void;
  online: boolean;
  onOnline: ((on: boolean) => void) | null;
  where: { wiki: string; cwd: string; open: (path: string) => void };
};

const sessions = new Map<string, Session>();
const stateListeners = new Set<(s: TermState) => void>();

/** ターミナルの起動・起動し直し */
function command(id: string, t: "start" | "restart") {
  const s = sessions.get(id);
  s?.send({ t, cols: s.term.cols, rows: s.term.rows });
}

function createSession(id: string, host: HTMLElement, where: Session["where"]): Session {
  const el = document.createElement("div");
  el.className = "term-xterm-host";
  host.appendChild(el);
  const term = new Terminal({
    fontFamily: '"Cascadia Mono", Menlo, Consolas, "BIZ UDGothic", "MS Gothic", monospace',
    fontSize: 13,
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
    macOptionIsMeta: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  import("@xterm/addon-webgl")
    .then(({ WebglAddon }) => {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      term.loadAddon(gl);
    })
    .catch(() => undefined); // WebGL が使えなければ標準の描画のまま
  // Ctrl+` はパネルの開閉、タブの操作のキー（tabKeys.ts）は画面で使うので、シェルに送らない
  term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.key === "`") && !tabAction(e, MAC, chordPending(), true));

  let ws: WebSocket | null = null;
  let retry = 0;
  const send = (msg: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
  const s: Session = { el, term, fit: () => undefined, send, online: true, onOnline: null, where };
  const setOnline = (on: boolean) => {
    s.online = on;
    s.onOnline?.(on);
  };

  const connect = () => {
    const sock = new WebSocket(termApi.url(id, term.cols, term.rows));
    sock.binaryType = "arraybuffer";
    ws = sock;
    sock.onopen = () => {
      retry = 0;
      setOnline(true);
      term.reset(); // サーバーがこれまでの出力を送り直す
    };
    sock.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        const m = JSON.parse(ev.data);
        if (m.t === "state") {
          const { t: _t, ...st } = m;
          for (const fn of stateListeners) fn(st as TermState);
        }
      } else {
        term.write(new Uint8Array(ev.data));
      }
    };
    sock.onclose = () => {
      setOnline(false);
      setTimeout(connect, Math.min(5000, 500 * 2 ** retry++)); // サーバーの再起動を待ってつなぎ直す
    };
  };

  s.fit = () => {
    if (!el.isConnected || el.offsetWidth === 0) return;
    const { cols, rows } = term;
    fit.fit();
    if (term.cols !== cols || term.rows !== rows) send({ t: "resize", cols: term.cols, rows: term.rows });
  };
  s.fit();
  connect();
  term.onData((d) => send({ t: "in", d }));
  // ファイルのパスと URL を押して開く（Wiki の中にあるファイルだけ）
  term.registerLinkProvider({
    provideLinks: (y, done) => {
      const line = term.buffer.active.getLine(y - 1);
      const { wiki: root, cwd } = s.where;
      if (!line || !root) return done(undefined);
      const cells = [];
      for (let x = 0; x < line.length; x++) {
        const c = line.getCell(x);
        cells.push({ chars: c?.getChars() ?? "", width: c?.getWidth() ?? 1 });
      }
      const { text, col, width } = cellText(cells);
      const found = findLinks(text);
      if (found.length === 0) return done(undefined);
      wikiFiles().then((files) => {
        const links = found.flatMap((l: TermLink) => {
          const rel = l.path ? wikiPath(l.path, cwd, root) : null;
          if (!l.url && !(rel && files.has(rel))) return [];
          return [{
            range: { start: { x: col[l.start] + 1, y }, end: { x: col[l.end - 1] + width[l.end - 1], y } },
            text: l.text,
            decorations: { underline: true, pointerCursor: true },
            activate: () => {
              if (l.url) return void window.open(l.url, "_blank", "noopener,noreferrer");
              if (l.heading) revealHeading(rel!, l.heading);
              else if (l.line) reveal(rel!, l.line, "");
              s.where.open(rel!);
            },
          }];
        });
        done(links.length ? links : undefined);
      });
    },
  });
  new ResizeObserver(() => s.fit()).observe(el);
  return s;
}

function TermView({ state, wiki, onOpenFile }: ViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const [online, setOnline] = useState(true);
  const where = { wiki, cwd: state.cwd, open: onOpenFile };
  const s = sessions.get(state.id);
  if (s) s.where = where;

  useEffect(() => {
    const host = box.current!;
    let s = sessions.get(state.id);
    if (!s) {
      s = createSession(state.id, host, where);
      sessions.set(state.id, s);
    } else {
      host.appendChild(s.el);
    }
    const sess = s;
    const onOnline = (on: boolean) => setOnline(on);
    sess.onOnline = onOnline;
    setOnline(sess.online);
    const fitAndFocus = () =>
      requestAnimationFrame(() => {
        sess.fit();
        sess.term.focus();
      });
    fitAndFocus();
    // ほかの画面の「〇〇と話す」から、見えているターミナルに入力を移す
    window.addEventListener(TERM_FOCUS, fitAndFocus);
    return () => {
      window.removeEventListener(TERM_FOCUS, fitAndFocus);
      if (sess.onOnline === onOnline) sess.onOnline = null;
      // 別の場所に付け替えたあとなら外さない
      if (sess.el.parentNode === host) host.removeChild(sess.el);
    };
  }, [state.id]);

  const exited = state.available && !state.running && state.started;
  return (
    <div class="term-view">
      <div class="term-xterm" ref={box} />
      {!state.available && (
        <div class="term-note">
          <p>
            <code>{state.command}</code> が見つからない。インストールするか、設定ファイル（<code>~/.config/wikidash/config.toml</code>）にフルパスを書いてサーバーを起動し直す。
          </p>
          <pre>{`[[terminal]]\nname = "${state.name}"\ncommand = ["/フルパス/${state.command}"]`}</pre>
        </div>
      )}
      {exited && (
        <div class="term-exit">
          {state.error ? `起動できない（${state.error}）` : `終了した（コード ${state.exitCode ?? "不明"}）`}
          <button class="term-btn primary" onClick={() => command(state.id, "start")}>
            起動する
          </button>
        </div>
      )}
      {!online && <div class="term-exit">サーバーにつなぎ直しています…</div>}
    </div>
  );
}
