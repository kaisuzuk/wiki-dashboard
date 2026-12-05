import { useCallback, useEffect, useState } from "preact/hooks";
import { api, baseName, diffTab, parseDiffTab, type DiffSpec, type MirrorStatus } from "./api";
import { DiffView, diffLabel } from "./components/DiffView";
import { GitPanel, type GitView } from "./components/GitPanel";
import { drafts } from "./drafts";
import { useGitStatus } from "./gitStatus";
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

type Layout = {
  tabs: string[];
  active: string;
  right: boolean;
  term?: boolean;
  termTab?: string | null;
  termH?: number;
  /** 左サイドバーの中身：エクスプローラーか、変更と履歴 */
  left?: "files" | "git";
  /** 変更と履歴のどれを見ているか */
  gitView?: GitView;
};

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
  const [unsaved, setUnsaved] = useState(drafts.all().length);
  const [prefill, setPrefill] = useState<{ title: string; related: string; at: number } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(layout));
    } catch {
      /* 保存できない環境では覚えない */
    }
  }, [layout]);

  useEffect(() => drafts.on(() => setUnsaved(drafts.all().length)), []);
  const git = useGitStatus();
  const reviewCount = git?.review?.length ?? 0;
  const changeCount = (git?.changes.length ?? 0) + unsaved + reviewCount;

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

  const openDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    // 同じファイルの同じ種類の比較タブは1つにする（新しい方に置き換える）
    setLayout((l) => {
      const same = l.tabs.find((t) => {
        const s = parseDiffTab(t);
        return s && s.kind === spec.kind && s.path === spec.path;
      });
      const tabs = same ? l.tabs.map((t) => (t === same ? id : t)) : [...l.tabs, id];
      return { ...l, tabs, active: id };
    });
  };

  const activeSpec = parseDiffTab(layout.active);
  const activeFile = layout.active === HOME ? null : activeSpec ? activeSpec.path : layout.active;
  const left = layout.left ?? "files";
  const setLeft = (v: "files" | "git") => setLayout((l) => ({ ...l, left: v }));
  const setGitView = (v: GitView) => setLayout((l) => ({ ...l, gitView: v }));
  /** ホームの「AI の確認待ち」：変更と履歴の「確認」を開き、1件目の比較を出す */
  const showReview = () => {
    setLayout((l) => ({ ...l, left: "git", gitView: "review" }));
    const first = git?.review?.[0];
    if (first) openDiff({ kind: "review", path: first.path });
  };
  /** 確認が済んだら、その比較タブを閉じて次の確認待ちを開く */
  const reviewed = (path: string) => {
    const id = diffTab({ kind: "review", path });
    closeTab(id);
    const next = git?.review?.find((r) => r.path !== path);
    if (next) openDiff({ kind: "review", path: next.path });
  };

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
                {(() => {
                  const spec = parseDiffTab(t);
                  return spec ? <span class="tab-diff">{diffLabel(spec)}</span> : baseName(t);
                })()}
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
          <button class={`act-btn${left === "files" ? " on" : ""}`} title="エクスプローラー" onClick={() => setLeft("files")}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
          </button>
          <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴（コミット・比較）" onClick={() => setLeft("git")}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
            {changeCount > 0 && (
              <span class={`act-badge${unsaved || reviewCount ? " warn" : ""}`} title={`AI の確認待ち ${reviewCount}件・コミットしていない変更 ${git?.changes.length ?? 0}件・未保存 ${unsaved}件`}>
                {changeCount}
              </span>
            )}
          </button>
        </nav>
        {left === "files" ? (
          <Explorer activePath={activeFile} activeTab={layout.active} onOpen={openFile} onDiff={openDiff} />
        ) : (
          <GitPanel activePath={activeFile} onDiff={openDiff} view={layout.gitView ?? "changes"} onView={setGitView} />
        )}
        <div class="center">
          <main class="main">
            {layout.active === HOME ? (
              <Home onOpen={openFile} onStart={startTask} review={reviewCount} onReview={showReview} />
            ) : activeSpec ? (
              <DiffView spec={activeSpec} key={layout.active} onOpen={openFile} onReviewed={reviewed} />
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
        {layout.right && <RightSidebar prefill={prefill} onClose={toggleRight} onOpen={openFile} activePath={activeFile} />}
      </div>
      <StatusBar
        connected={connected}
        wiki={wiki}
        mirror={mirror}
        unsaved={unsaved}
        onUnsaved={() => setLeft("git")}
        onRunMirror={() => api.runMirror().then(refreshMirror)}
        onOpen={openFile}
        onShowTime={() => setLayout((l) => ({ ...l, right: true }))}
      />
    </div>
  );
}
