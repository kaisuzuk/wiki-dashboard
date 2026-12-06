import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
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
import { TERM_FOCUS, TerminalPanel } from "./components/TerminalPanel";
import { ChildHome, NewSession, RepoExplorer, RepoView } from "./components/Sessions";
import { RepoGitPanel, useRepoChanges } from "./components/RepoPanels";
import { refreshSessions, setSessions, useSessions } from "./sessions";
import { startWork, stopWork } from "./recordWork";
import { AiPanel } from "./components/AiPanel";
import { STATE_LABEL, useAi } from "./ai";
import type { AiState } from "./api";
import { sessionApi, type Child } from "./api";

const HOME = "home";
const WIKI = "wiki"; // 親セッション（Wiki）
const NEW = "new"; // 新しい作業を作る画面
const STORE_KEY = "wikidash.layout";

/** セッションごとの画面の状態（開いているタブ、左サイドバー、ターミナルのタブ） */
type View = {
  tabs: string[];
  active: string;
  /** 左サイドバーの中身：エクスプローラーか、変更と履歴 */
  left?: "files" | "git";
  /** 変更と履歴のどれを見ているか */
  gitView?: GitView;
  termTab?: string | null;
};

type Layout = {
  right: boolean;
  /** 右の「AI の作業」パネル */
  ai?: boolean;
  term?: boolean;
  termH?: number;
  /** 右の「今日の時間」と「AI の作業」の幅（px） */
  rightW?: number;
  aiW?: number;
  /** 今のセッション：wiki・new・子セッションの id */
  current?: string;
  views: Record<string, View>;
};

const emptyView = (id: string): View => ({ tabs: [], active: id === WIKI ? HOME : "" });

function loadLayout(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    if (v && v.views) return v;
    if (Array.isArray(v?.tabs)) {
      const { tabs, active, left, gitView, termTab, right, term, termH } = v;
      return { right, term, termH, current: WIKI, views: { [WIKI]: { tabs, active, left, gitView, termTab } } };
    }
  } catch {
    /* 初回 */
  }
  return { right: true, current: WIKI, views: { [WIKI]: emptyView(WIKI) } };
}

const SIDE_MIN = 220;

/** 右のパネルの枠。左の縁をドラッグで幅を変える（中身で幅は変わらない） */
function SidePane({ width, onWidth, children }: { width: number; onWidth: (w: number | undefined) => void; children: ComponentChildren }) {
  const drag = (e: PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const move = (ev: PointerEvent) => onWidth(Math.round(Math.max(SIDE_MIN, Math.min(window.innerWidth * 0.6, width + startX - ev.clientX))));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-x");
    };
    document.body.classList.add("resizing-x");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div class="side-pane" style={{ width: `${width}px` }}>
      <div class="side-grip" onPointerDown={drag} onDblClick={() => onWidth(undefined)} title="ドラッグで幅を変える（ダブルクリックで元の幅）" />
      {children}
    </div>
  );
}

export function App() {
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [connected, setConnected] = useState(events.connected);
  const [wiki, setWiki] = useState("");
  const [mirror, setMirror] = useState<MirrorStatus | null>(null);
  const [termMounted, setTermMounted] = useState(false); // 一度開いたら、閉じてもつないだままにする
  const [unsaved, setUnsaved] = useState(drafts.all().length);
  const [prefill, setPrefill] = useState<{ title: string; related: string; at: number } | null>(null);
  const sessions = useSessions();
  const aiItems = useAi();
  const aiOf = (session: string): AiState | null => {
    const xs = aiItems.filter((i) => i.session === session).map((i) => i.state);
    return xs.includes("waiting") ? "waiting" : xs.includes("running") ? "running" : xs.includes("idle") ? "idle" : null;
  };
  const aiBusy = aiItems.filter((i) => i.state === "running" || i.state === "waiting");
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const begun = useRef(new Set<string>());
  const aiItemsRef = useRef(aiItems);
  aiItemsRef.current = aiItems;
  const currentRef = useRef(layout.current ?? WIKI);
  currentRef.current = layout.current ?? WIKI;

  /** 子セッションができたら：そのタブに切り替えてターミナルを開き、作業記録を始める（画面から作っても親の AI が作っても1回だけ） */
  const begin = (c: Child) => {
    if (begun.current.has(c.id)) return;
    begun.current.add(c.id);
    setLayout((l) => ({ ...l, current: c.id, term: true, views: { ...l.views, [c.id]: l.views[c.id] ?? emptyView(c.id) } }));
    setPrefill({ title: c.title, related: c.related ?? "", at: Date.now() });
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
    startWork(c.title, c.related ?? null).catch(() => setNotice({ text: `「${c.title}」の作業記録を始められませんでした。右の「今日の時間」から始めてください。`, warn: true }));
  };

  /** AI の応答が終わった・許可を待っているとき、ブラウザの通知で知らせる（画面を見ていないときと、別のセッションを見ているとき） */
  const notifyAi = (term: string, state: AiState, notice: string) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const it = aiItemsRef.current.find((i) => i.term === term);
    const viewing = it && document.visibilityState === "visible" && (it.session === "wiki" ? currentRef.current === WIKI : currentRef.current === it.session);
    if (viewing) return;
    const title = it ? `「${it.title}」の ${it.agent}` : "AI";
    const n = new Notification(state === "waiting" ? `${title}が許可を待っています` : `${title}が応答を終えました`, { body: notice || it?.prompt || "", tag: term });
    n.onclick = () => {
      window.focus();
      if (it) openAiSession(it.session, it.term);
      n.close();
    };
  };

  /** 子セッションが閉じたら：Wiki に戻り、報告を受け取った親の AI のターミナルを開く */
  const childDone = (ev: { id: string; title: string; outcome: "done" | "paused"; report: boolean; delivered: boolean }) => {
    setLayout((l) => {
      const views = { ...l.views };
      delete views[ev.id];
      const w = views[WIKI] ?? emptyView(WIKI);
      views[WIKI] = { ...w, termTab: "claude" };
      return { ...l, current: WIKI, term: true, views };
    });
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
    const what = ev.outcome === "paused" ? "中断" : "完了";
    if (!ev.delivered) setNotice({ text: `「${ev.title}」を${what}にしました。親の Claude に報告を渡せませんでした（Wiki のターミナルを確かめてください）。`, warn: true });
    else if (!ev.report) setNotice({ text: `「${ev.title}」を${what}にしました。子の AI から報告が来なかったため、そのことを親の Claude に伝えました（下のターミナル）。`, warn: true });
    else setNotice({ text: `「${ev.title}」を${what}にしました。報告を親の Claude に渡しました（下のターミナル）。親の Claude が作業記録の進捗・残課題と関連のタスクを書き込みます（タスクの変更は「確認」に並びます）。` });
  };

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
      if (ev.type === "sessions" && ev.created) {
        const id = ev.created;
        sessionApi.list().then((info) => {
          setSessions(info);
          const c = info.children.find((x) => x.id === id);
          if (c) begin(c);
        });
      }
      // 子の作業を終えるとき（画面の「この作業を閉じる」でも、子の AI が自分で終えるときでも）、作業記録を終える
      if (ev.type === "child-finish") stopWork(ev.title, { pause: ev.outcome === "paused" }).catch(() => undefined);
      if (ev.type === "child-done") childDone(ev);
      if (ev.type === "ai" && ev.prev === "running" && (ev.state === "idle" || ev.state === "waiting")) notifyAi(ev.term, ev.state, ev.notice);
    });
    return () => {
      offState();
      off();
    };
  }, [refreshMirror]);

  // --- セッション ---
  const children = sessions?.children ?? [];
  const requested = layout.current ?? WIKI;
  const child: Child | null = children.find((c) => c.id === requested) ?? null;
  // 子セッションがなくなっていたら Wiki に戻す（一覧を読み込む前は待つ）
  const cur = requested === WIKI || requested === NEW || child || !sessions ? requested : WIKI;
  const view: View = layout.views[cur] ?? emptyView(cur);
  const isWiki = cur === WIKI;

  const updateView = (id: string, fn: (v: View) => View) =>
    setLayout((l) => ({ ...l, views: { ...l.views, [id]: fn(l.views[id] ?? emptyView(id)) } }));
  const setCurrentView = (fn: (v: View) => View) => updateView(cur, fn);

  /** セッションを切り替える。子セッションに入るとき、作業記録の入力欄にその作業を入れる（記録中の作業はそのまま） */
  const switchTo = (id: string) => {
    setLayout((l) => ({ ...l, current: id }));
    const c = children.find((x) => x.id === id);
    if (c) setPrefill({ title: c.title, related: c.related ?? "", at: Date.now() });
  };

  /** Wiki のノートを開く（子セッションから開いたときは Wiki に切り替える） */
  const openFile = (path: string) =>
    setLayout((l) => {
      const v = l.views[WIKI] ?? emptyView(WIKI);
      return { ...l, current: WIKI, views: { ...l.views, [WIKI]: { ...v, tabs: v.tabs.includes(path) ? v.tabs : [...v.tabs, path], active: path } } };
    });

  const openDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    // 同じファイルの同じ種類の比較タブは1つにする（新しい方に置き換える）
    setLayout((l) => {
      const v = l.views[WIKI] ?? emptyView(WIKI);
      const same = v.tabs.find((t) => {
        const s = parseDiffTab(t);
        return s && s.kind === spec.kind && s.path === spec.path;
      });
      const tabs = same ? v.tabs.map((t) => (t === same ? id : t)) : [...v.tabs, id];
      return { ...l, current: WIKI, views: { ...l.views, [WIKI]: { ...v, tabs, active: id } } };
    });
  };

  const openRepoFile = (path: string) => setCurrentView((v) => ({ ...v, tabs: v.tabs.includes(path) ? v.tabs : [...v.tabs, path], active: path }));

  const activeSpec = cur === NEW ? null : parseDiffTab(view.active);
  const activeFile = !isWiki || view.active === HOME ? null : activeSpec ? activeSpec.path : view.active;
  const left = cur === NEW ? "files" : (view.left ?? "files");
  const setLeft = (v: "files" | "git") => updateView(isWiki ? WIKI : cur, (x) => ({ ...x, left: v }));
  const repoChanges = useRepoChanges(child);
  const childFile = child ? (activeSpec ? activeSpec.path : view.active || null) : null;
  /** 子セッションの変更の比較タブ（同じファイルは1つにまとめる） */
  const openRepoDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    setCurrentView((v) => {
      const same = v.tabs.find((t) => {
        const s = parseDiffTab(t);
        return s?.kind === "repo" && s.path === spec.path && (s.from ?? "start") === ((spec as typeof s).from ?? "start");
      });
      return { ...v, tabs: same ? v.tabs.map((t) => (t === same ? id : t)) : [...v.tabs, id], active: id };
    });
  };
  const setGitView = (v: GitView) => updateView(WIKI, (x) => ({ ...x, gitView: v }));
  /** ホームの「AI の確認待ち」：変更と履歴の「確認」を開き、1件目の比較を出す */
  const showReview = () => {
    updateView(WIKI, (x) => ({ ...x, left: "git", gitView: "review" }));
    const first = git?.review?.[0];
    if (first) openDiff({ kind: "review", path: first.path });
  };
  /** 確認が済んだら、その比較タブを閉じて次の確認待ちを開く */
  const reviewed = (path: string) => {
    closeTab(diffTab({ kind: "review", path }));
    const next = git?.review?.find((r) => r.path !== path);
    if (next) openDiff({ kind: "review", path: next.path });
  };

  const homeTab = isWiki ? HOME : "";
  const closeTab = (path: string) =>
    setCurrentView((v) => {
      const i = v.tabs.indexOf(path);
      const tabs = v.tabs.filter((t) => t !== path);
      const active = v.active === path ? (tabs[Math.min(i, tabs.length - 1)] ?? homeTab) : v.active;
      return { ...v, tabs, active };
    });

  /** ホームのタスクの ▶：右サイドバーを開き、作業名と関連を入れる */
  const startTask = (item: Item) => {
    setLayout((l) => ({ ...l, right: true }));
    setPrefill({ title: item.title, related: item.path, at: Date.now() });
  };

  const toggleRight = () => setLayout((l) => ({ ...l, right: !l.right }));
  const toggleAi = () => setLayout((l) => ({ ...l, ai: !l.ai }));
  /** AI の作業パネルから：そのセッションに切り替えて、その AI のターミナルを開く */
  const openAiSession = (session: string, term: string) => {
    setLayout((l) => {
      const id = session === "wiki" ? WIKI : session;
      const v = l.views[id] ?? emptyView(id);
      return { ...l, current: id, term: true, views: { ...l.views, [id]: id === WIKI ? { ...v, termTab: term } : v } };
    });
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
  };
  const toggleTerm = () => setLayout((l) => ({ ...l, term: !l.term }));
  const openTerm = () => {
    setLayout((l) => ({ ...l, term: true }));
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 50);
  };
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

  const created = (c: Child) => {
    refreshSessions();
    begin(c);
  };
  /** 「この作業を閉じる」：子の AI に報告を書かせて親に渡す（作業記録は child-finish の通知で終える） */
  const finishChild = (c: Child, outcome: "done" | "paused") =>
    sessionApi.finish(c.id, outcome)
      .then(setSessions);

  const tabLabel = (t: string) => {
    const spec = parseDiffTab(t);
    return spec ? <span class="tab-diff">{diffLabel(spec)}</span> : baseName(t);
  };
  const agentShort = (id: string) => (id === "copilot" ? "Copilot" : id === "claude" ? "Claude" : (sessions?.agents.find((a) => a.id === id)?.name ?? id));

  const main = () => {
    if (cur === NEW) return <NewSession info={sessions} onCreated={created} related={activeFile && !activeFile.startsWith("1_daily/") ? activeFile : null} />;
    if (child) {
      if (activeSpec) return <DiffView spec={activeSpec} key={view.active} onOpen={openRepoFile} />;
      return view.active ? (
        <RepoView repo={child.repo} path={view.active} key={view.active} />
      ) : (
        <ChildHome
          child={child}
          info={sessions}
          onWiki={openFile}
          onTerminal={openTerm}
          onFinish={(o) => finishChild(child, o)}
        />
      );
    }
    if (view.active === HOME) return <Home onOpen={openFile} onStart={startTask} review={reviewCount} onReview={showReview} />;
    if (activeSpec) return <DiffView spec={activeSpec} key={view.active} onOpen={openFile} onReviewed={reviewed} />;
    return <NoteView path={view.active} key={view.active} onOpen={openFile} />;
  };

  return (
    <div class="shell">
      <header class="topbar">
        <span class="app-name">Wiki ダッシュボード</span>
        <nav class="sess-tabs">
          <button class={`sess-tab${isWiki ? " on" : ""}`} onClick={() => switchTo(WIKI)} title="Wiki（ホーム・ノート・親の AI）">
            <AiDot state={aiOf("wiki")} />
            Wiki
          </button>
          {children.map((c) => (
            <button key={c.id} class={`sess-tab${child?.id === c.id ? " on" : ""}`} onClick={() => switchTo(c.id)} title={`${c.title}（${agentShort(c.agent)}）`}>
              <AiDot state={aiOf(c.id)} />
              <span class="sess-tab-title">{c.title}</span>
              <span class="sess-agent">{agentShort(c.agent)}</span>
            </button>
          ))}
          <button class={`sess-tab add${cur === NEW ? " on" : ""}`} onClick={() => switchTo(NEW)} title="新しい作業（リポジトリで AI と作業する）">
            ＋ 新しい作業
          </button>
        </nav>
        <span class="fill" />
        <button class={`toggle${layout.term ? " on" : ""}`} onClick={toggleTerm} title="Ctrl+`">
          ターミナル
        </button>
        <button class={`toggle${layout.ai ? " on" : ""}`} onClick={toggleAi} title="AI の作業状況（応答中・許可待ち・ToDo）と、AI への問い合わせ">
          AI の作業
          {aiBusy.length > 0 && <span class={`toggle-badge${aiBusy.some((i) => i.state === "waiting") ? " warn" : ""}`}>{aiBusy.length}</span>}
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
          {child && (
            <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴（この作業の変更・AI の編集・コミット）" onClick={() => setLeft("git")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
              {(repoChanges?.changes.length ?? 0) > 0 && <span class="act-badge" title={`この作業で変わったファイル ${repoChanges?.changes.length}件`}>{repoChanges?.changes.length}</span>}
            </button>
          )}
          {isWiki && (
            <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴（コミット・比較）" onClick={() => setLeft("git")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
              {changeCount > 0 && (
                <span class={`act-badge${unsaved || reviewCount ? " warn" : ""}`} title={`AI の確認待ち ${reviewCount}件・コミットしていない変更 ${git?.changes.length ?? 0}件・未保存 ${unsaved}件`}>
                  {changeCount}
                </span>
              )}
            </button>
          )}
        </nav>
        {child ? (
          left === "git" ? (
            <RepoGitPanel child={child} data={repoChanges} activePath={childFile} view={view.gitView ?? "changes"} onView={(g) => updateView(cur, (x) => ({ ...x, gitView: g }))} onDiff={openRepoDiff} />
          ) : (
            <RepoExplorer child={child} info={sessions} activePath={childFile} activeTab={view.active || null} changes={repoChanges} onOpen={openRepoFile} onDiff={openRepoDiff} />
          )
        ) : left === "files" || !isWiki ? (
          <Explorer activePath={activeFile} activeTab={view.active} onOpen={openFile} onDiff={openDiff} />
        ) : (
          <GitPanel activePath={activeFile} onDiff={openDiff} view={view.gitView ?? "changes"} onView={setGitView} />
        )}
        <div class="center">
          {cur !== NEW && (
            <nav class="tabs editor-tabs">
              <button class={`tab${view.active === homeTab ? " on" : ""}`} onClick={() => setCurrentView((v) => ({ ...v, active: homeTab }))}>
                {isWiki ? "ホーム" : "概要"}
              </button>
              {view.tabs.map((t) => (
                <span class={`tab${view.active === t ? " on" : ""}`} key={t} title={t}>
                  <button class="tab-label" onClick={() => setCurrentView((v) => ({ ...v, active: t }))}>
                    {tabLabel(t)}
                  </button>
                  <button class="tab-close" title="閉じる" onClick={() => closeTab(t)}>
                    ×
                  </button>
                </span>
              ))}
            </nav>
          )}
          {notice && (
            <div class={`app-notice${notice.warn ? " warn" : ""}`}>
              <span class="fill">{notice.text}</span>
              <button class="link" onClick={() => setNotice(null)} title="閉じる">
                ×
              </button>
            </div>
          )}
          <main class="main">{main()}</main>
          {(layout.term || termMounted) && (
            <TerminalPanel
              open={!!layout.term}
              height={layout.termH ?? 320}
              only={child ? [child.term] : undefined}
              active={child ? child.term : (view.termTab ?? null)}
              onActive={(id) => !child && updateView(WIKI, (v) => ({ ...v, termTab: id }))}
              onHeight={(h) => setLayout((l) => ({ ...l, termH: h }))}
              onClose={toggleTerm}
            />
          )}
        </div>
        {layout.ai && (
          <SidePane width={layout.aiW ?? 300} onWidth={(w) => setLayout((l) => ({ ...l, aiW: w }))}>
            <AiPanel current={cur === NEW ? "" : isWiki ? "wiki" : cur} onClose={toggleAi} onOpen={openAiSession} onOpenFile={openFile} />
          </SidePane>
        )}
        {layout.right && (
          <SidePane width={layout.rightW ?? 320} onWidth={(w) => setLayout((l) => ({ ...l, rightW: w }))}>
            <RightSidebar prefill={prefill} onClose={toggleRight} onOpen={openFile} activePath={activeFile} />
          </SidePane>
        )}
      </div>
      <StatusBar
        connected={connected}
        wiki={wiki}
        mirror={mirror}
        unsaved={unsaved}
        onUnsaved={() => (switchTo(WIKI), setLeft("git"))}
        onRunMirror={() => api.runMirror().then(refreshMirror)}
        onOpen={openFile}
        onShowTime={() => setLayout((l) => ({ ...l, right: true }))}
      />
    </div>
  );
}

/** セッションのタブの印：応答中（青）・許可待ち（橙）。入力待ち・未起動は出さない */
function AiDot({ state }: { state: AiState | null }) {
  if (state !== "running" && state !== "waiting") return null;
  return <span class={`ai-dot ${state}`} title={`AI：${STATE_LABEL[state]}`} />;
}
