import { useCallback, useEffect, useState } from "preact/hooks";
import { api, baseName, type MirrorStatus } from "./api";
import { events } from "./events";
import { Explorer } from "./components/Explorer";
import { Home } from "./components/Home";
import type { Item } from "./home";
import { NoteView } from "./components/NoteView";
import { RightSidebar } from "./components/RightSidebar";
import { StatusBar } from "./components/StatusBar";
import { TerminalPanel } from "./components/TerminalPanel";

const HOME = "home";
const STORE_KEY = "wikidash.layout";

type Layout = { tabs: string[]; active: string; right: boolean; term?: boolean; termTab?: string | null; termH?: number };

function loadLayout(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    if (Array.isArray(v.tabs)) return v;
  } catch {
    /* 初回 */
  }
  return { tabs: [], active: HOME, right: true };
}

export function App() {
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [connected, setConnected] = useState(events.connected);
  const [wiki, setWiki] = useState("");
  const [mirror, setMirror] = useState<MirrorStatus | null>(null);
  const [termMounted, setTermMounted] = useState(false); // 一度開いたら、閉じてもつないだままにする
  const [prefill, setPrefill] = useState<{ title: string; related: string; at: number } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(layout));
    } catch {
      /* 保存できない環境では覚えない */
    }
  }, [layout]);

  const refreshMirror = useCallback(() => api.mirror().then(setMirror, () => undefined), []);

  useEffect(() => {
    api.health().then((h) => setWiki(h.wiki));
    refreshMirror();
    const offState = events.onState((c) => {
      setConnected(c);
      if (c) refreshMirror();
    });
    const off = events.on((ev) => {
      if (ev.type === "mirror") setMirror((m) => ({ ...m, target: m?.target ?? null, lastSync: ev.conflicts.length ? m?.lastSync : ev.at, pending: false, conflicts: ev.conflicts }));
      if (ev.type === "files") setMirror((m) => (m?.target ? { ...m, pending: true } : m));
    });
    return () => {
      offState();
      off();
    };
  }, [refreshMirror]);

  const openFile = (path: string) =>
    setLayout((l) => ({ ...l, tabs: l.tabs.includes(path) ? l.tabs : [...l.tabs, path], active: path }));

  const closeTab = (path: string) =>
    setLayout((l) => {
      const i = l.tabs.indexOf(path);
      const tabs = l.tabs.filter((t) => t !== path);
      const active = l.active === path ? (tabs[Math.min(i, tabs.length - 1)] ?? HOME) : l.active;
      return { ...l, tabs, active };
    });

  /** ホームのタスクの ▶：右サイドバーを開き、作業名と関連を入れる */
  const startTask = (item: Item) => {
    setLayout((l) => ({ ...l, right: true }));
    setPrefill({ title: item.title, related: item.path, at: Date.now() });
  };

  const toggleRight = () => setLayout((l) => ({ ...l, right: !l.right }));
  const toggleTerm = () => setLayout((l) => ({ ...l, term: !l.term }));
  useEffect(() => {
    if (layout.term) setTermMounted(true);
  }, [layout.term]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "`") {
        e.preventDefault();
        toggleTerm();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div class="shell">
      <header class="topbar">
        <span class="app-name">Wiki ダッシュボード</span>
        <nav class="tabs">
          <button class={`tab${layout.active === HOME ? " on" : ""}`} onClick={() => setLayout((l) => ({ ...l, active: HOME }))}>
            ホーム
          </button>
          {layout.tabs.map((t) => (
            <span class={`tab${layout.active === t ? " on" : ""}`} key={t} title={t}>
              <button class="tab-label" onClick={() => setLayout((l) => ({ ...l, active: t }))}>
                {baseName(t)}
              </button>
              <button class="tab-close" title="閉じる" onClick={() => closeTab(t)}>
                ×
              </button>
            </span>
          ))}
        </nav>
        <span class="fill" />
        <button class={`toggle${layout.term ? " on" : ""}`} onClick={toggleTerm} title="Ctrl+`">
          ターミナル
        </button>
        <button class={`toggle${layout.right ? " on" : ""}`} onClick={toggleRight}>
          今日の時間
        </button>
      </header>
      <div class="body">
        <nav class="activity">
          <span class="act on" title="エクスプローラー" />
        </nav>
        <Explorer activePath={layout.active === HOME ? null : layout.active} onOpen={openFile} />
        <div class="center">
          <main class="main">
            {layout.active === HOME ? (
              <Home onOpen={openFile} onStart={startTask} />
            ) : (
              <NoteView path={layout.active} key={layout.active} onOpen={openFile} />
            )}
          </main>
          {(layout.term || termMounted) && (
            <TerminalPanel
              open={!!layout.term}
              height={layout.termH ?? 320}
              active={layout.termTab ?? null}
              onActive={(id) => setLayout((l) => ({ ...l, termTab: id }))}
              onHeight={(h) => setLayout((l) => ({ ...l, termH: h }))}
              onClose={toggleTerm}
            />
          )}
        </div>
        {layout.right && <RightSidebar prefill={prefill} onClose={toggleRight} onOpen={openFile} activePath={layout.active === HOME ? null : layout.active} />}
      </div>
      <StatusBar connected={connected} wiki={wiki} mirror={mirror} onRunMirror={() => api.runMirror().then(refreshMirror)} />
    </div>
  );
}
