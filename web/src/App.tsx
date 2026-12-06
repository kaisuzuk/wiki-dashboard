import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api, baseName, diffTab, parseDiffTab, type DiffSpec, type MirrorStatus } from "./api";
import { DiffView, diffLabel } from "./components/DiffView";
import { GitPanel, gitView, type GitView } from "./components/GitPanel";
import { drafts } from "./drafts";
import { useGitStatus } from "./gitStatus";
import { events } from "./events";
import { Explorer } from "./components/Explorer";
import { Home } from "./components/Home";
import { NoteView } from "./components/NoteView";
import { RightSidebar } from "./components/RightSidebar";
import { StatusBar } from "./components/StatusBar";
import { TERM_FOCUS, TerminalPanel } from "./components/TerminalPanel";
import { ChildHome, NewSession, RepoExplorer, RepoView } from "./components/Sessions";
import { RepoGitPanel, useRepoChanges } from "./components/RepoPanels";
import { refreshSessions, setSessions, useSessions } from "./sessions";
import { AiPanel } from "./components/AiPanel";
import { SidePane } from "./components/SidePane";
import { STATE_LABEL, useAi } from "./ai";
import type { AiState } from "./api";
import { sessionApi, type Child } from "./api";
import { BROWSER_PANE, BrowserPane } from "./components/BrowserPane";
import { EditorSplit } from "./components/EditorSplit";
import { EditorGroup, type TabDrag } from "./components/EditorGroup";
import * as groups from "./groups";
import { QuickOpen } from "./components/QuickOpen";
import { SearchPanel } from "./components/SearchPanel";
import { recent } from "./search";
import type { Group, Groups } from "./groups";

const HOME = "home";
const WIKI = "wiki"; // 親セッション（Wiki）
const NEW = "new"; // 新しい作業を作る画面
const STORE_KEY = "wikidash.layout";

/** セッションごとの画面の状態（左右のエディターグループとそのタブ、左サイドバー、ターミナルのタブ） */
type View = Groups & {
  /** 左のグループの幅（%） */
  splitRatio?: number;
  browserUrl?: string;
  /** 左サイドバーの中身：エクスプローラーか、変更と履歴 */
  left?: "files" | "git" | "search";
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
  /** 右サイドバーと「AI の作業」の幅（px） */
  rightW?: number;
  aiW?: number;
  /** 今のセッション：wiki・new・子セッションの id */
  current?: string;
  views: Record<string, View>;
};

const emptyView = (id: string): View => ({ tabs: [], active: id === WIKI ? HOME : "" });

/** そのセッションの決まったタブ（Wiki はホーム、子セッションは概要） */
const homeOf = (id: string) => (id === WIKI ? HOME : "");

function loadLayout(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    if (v && v.views) {
      const views: Record<string, View> = {};
      for (const [k, x] of Object.entries(v.views as Record<string, View>)) views[k] = groups.migrate(x);
      return { ...v, views };
    }
    if (Array.isArray(v?.tabs)) {
      const { tabs, active, left, gitView, termTab, right, term, termH } = v;
      return { right, term, termH, current: WIKI, views: { [WIKI]: { tabs, active, left, gitView, termTab } } };
    }
  } catch {
    /* 初回 */
  }
  return { right: true, current: WIKI, views: { [WIKI]: emptyView(WIKI) } };
}

export function App() {
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [connected, setConnected] = useState(events.connected);
  const [wiki, setWiki] = useState("");
  const [mirror, setMirror] = useState<MirrorStatus | null>(null);
  const [termMounted, setTermMounted] = useState(false); // 一度開いたら、閉じてもつないだままにする
  const [unsaved, setUnsaved] = useState(drafts.all().length);
  /** タスクノートの「新しい作業」から：作業名と関連を入れて新しい作業の画面を開く */
  const [newFrom, setNewFrom] = useState<{ title: string; related: string; at: number } | null>(null);
  const sessions = useSessions();
  const aiItems = useAi();
  const aiOf = (session: string): AiState | null => {
    const xs = aiItems.filter((i) => i.session === session).map((i) => i.state);
    return xs.includes("waiting") ? "waiting" : xs.includes("running") ? "running" : xs.includes("idle") ? "idle" : null;
  };
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const begun = useRef(new Set<string>());
  const aiItemsRef = useRef(aiItems);
  aiItemsRef.current = aiItems;
  const currentRef = useRef(layout.current ?? WIKI);
  currentRef.current = layout.current ?? WIKI;
  /** キー操作の対象のセッション（なくなった子セッションは Wiki） */
  const curRef = useRef(WIKI);

  /** 子セッションができたら：そのタブに切り替えてターミナルを開く（画面から作っても親の AI が作っても1回だけ。作業記録はサーバーが書く） */
  const begin = (c: Child) => {
    if (begun.current.has(c.id)) return;
    begun.current.add(c.id);
    setLayout((l) => ({ ...l, current: c.id, term: true, views: { ...l.views, [c.id]: l.views[c.id] ?? emptyView(c.id) } }));
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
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
    if (!ev.delivered) setNotice({ text: `「${ev.title}」を${what}にしました。親の Claude に報告を渡せませんでした`, warn: true });
    else if (!ev.report) setNotice({ text: `「${ev.title}」を${what}にしました。報告は来ませんでした`, warn: true });
    else setNotice({ text: `「${ev.title}」を${what}にしました。報告を親の Claude に渡しました` });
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
    setConnected(events.connected); // 画面を出す前につながっていた分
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
  curRef.current = cur;
  const isWiki = cur === WIKI;

  const updateView = (id: string, fn: (v: View) => View) =>
    setLayout((l) => ({ ...l, views: { ...l.views, [id]: fn(l.views[id] ?? emptyView(id)) } }));
  const setCurrentView = (fn: (v: View) => View) => updateView(cur, fn);

  /** セッションを切り替える */
  const switchTo = (id: string) => {
    if (id === NEW) setNewFrom(null);
    setLayout((l) => ({ ...l, current: id }));
  };
  const newWork = (title: string, related: string) => {
    setLayout((l) => ({ ...l, current: NEW }));
    setNewFrom({ title, related, at: Date.now() });
  };

  /** Wiki のノートを開く（子セッションから開いたときは Wiki に切り替える） */
  const openFile = (path: string) =>
    setLayout((l) => {
      const v = l.views[WIKI] ?? emptyView(WIKI);
      return { ...l, current: WIKI, views: { ...l.views, [WIKI]: groups.open(v, path, HOME) } };
    });

  const openDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    // 同じファイルの同じ種類の比較タブは1つにする（新しい方に置き換える）
    setLayout((l) => {
      const v = l.views[WIKI] ?? emptyView(WIKI);
      const same = (t: string) => {
        const s = parseDiffTab(t);
        return !!s && s.kind === spec.kind && s.path === spec.path;
      };
      return { ...l, current: WIKI, views: { ...l.views, [WIKI]: groups.replaceOrOpen(v, id, same, HOME) } };
    });
  };

  const openRepoFile = (path: string) => setCurrentView((v) => groups.open(v, path, homeOf(cur)));

  const split = cur !== NEW && groups.isSplit(view);
  const focus: Group = groups.focusOf(view);
  const shown = groups.focusedActive(view);
  const activeSpec = cur === NEW ? null : parseDiffTab(shown);
  const activeFile = !isWiki || shown === HOME || shown === BROWSER_PANE ? null : activeSpec ? activeSpec.path : shown;
  const left = cur === NEW ? "files" : (view.left ?? "files");
  const setLeft = (v: "files" | "git" | "search") => updateView(isWiki ? WIKI : cur, (x) => ({ ...x, left: v }));
  const repoChanges = useRepoChanges(child);
  const childFile = child ? (activeSpec ? activeSpec.path : shown || null) : null;
  /** 子セッションの変更の比較タブ（同じファイルは1つにまとめる） */
  const openRepoDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    setCurrentView((v) => groups.replaceOrOpen(v, id, (t) => {
      const s = parseDiffTab(t);
      return s?.kind === "repo" && s.path === spec.path && (s.from ?? "start") === ((spec as typeof s).from ?? "start");
    }, homeOf(cur)));
  };
  const setGitView = (v: GitView) => updateView(WIKI, (x) => ({ ...x, gitView: v }));
  /** ホームの「AI の確認待ち」：変更と履歴の「変更」を開き、1件目の比較を出す */
  const showReview = () => {
    updateView(WIKI, (x) => ({ ...x, left: "git", gitView: "changes" }));
    const first = git?.review?.[0];
    if (first) openDiff({ kind: "review", path: first.path });
  };
  /** 確認が済んだら、その比較タブを閉じて次の確認待ちを開く */
  const reviewed = (path: string) => {
    closeTab(diffTab({ kind: "review", path }));
    const next = git?.review?.find((r) => r.path !== path);
    if (next) openDiff({ kind: "review", path: next.path });
  };

  const homeTab = homeOf(cur);
  /** どのグループからも閉じる */
  const closeTab = (path: string) => setCurrentView((v) => groups.closeEverywhere(v, path, homeTab));
  const [drag, setDrag] = useState<TabDrag | null>(null);
  /** ファイル内の検索の欄（開いているグループ）・ファイル名で開く・全文検索のパネルを開き直した印 */
  const [find, setFindBar] = useState<{ group: Group; replace: boolean; stamp: number } | null>(null);
  const [quick, setQuick] = useState(false);
  const [searchStamp, setSearchStamp] = useState(0);
  const sessionKey = isWiki ? "wiki" : cur;
  // 最近開いたノート（ファイル名で開くの空のときに出す）
  useEffect(() => {
    if (cur !== NEW && shown && shown !== HOME && shown !== BROWSER_PANE && !parseDiffTab(shown)) recent.add(sessionKey, shown);
  }, [sessionKey, shown]);
  /** キー操作から今の画面を見る */
  const keyState = useRef({ view, focus, cur });
  keyState.current = { view, focus, cur };

  /** AI の作業はターミナルの右に出す。閉じたターミナルで開くときはターミナルも開く */
  const toggleAi = () => setLayout((l) => (l.ai && l.term ? { ...l, ai: false } : { ...l, ai: true, term: true }));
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
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if ((e.target as Element | null)?.closest?.(".term-panel, .xterm")) return;
      const id = curRef.current;
      if (id === NEW) return;
      const key = e.key.toLowerCase();
      // 検索：Ctrl/⌘+Shift+F で全文検索、Ctrl/⌘+P でファイル名で開く、Ctrl/⌘+F・H でファイル内の検索（ノートを開いているときだけ）
      if (e.shiftKey && key === "f") {
        e.preventDefault();
        updateView(id, (v) => ({ ...v, left: "search" }));
        setSearchStamp(Date.now());
        return;
      }
      if (e.shiftKey) return;
      if (key === "p") {
        e.preventDefault();
        setQuick(true);
        return;
      }
      if (key === "f" || key === "h") {
        const { view: v, focus: f } = keyState.current;
        const inEditor = (e.target as Element | null)?.closest?.(".editor-group");
        const g: Group = inEditor ? (Number(inEditor.getAttribute("data-group")) as Group) : f;
        const shownTab = groups.activeOf(v, g);
        if (!shownTab || shownTab === HOME || shownTab === BROWSER_PANE) return;
        e.preventDefault();
        setFindBar({ group: g, replace: key === "h", stamp: Date.now() });
        return;
      }
      // エディターグループ：Ctrl/⌘+\ で右に分割、Ctrl/⌘+1・2 で左右を切り替える（ターミナルの中では使わない）
      const g = e.key === "1" ? 0 : e.key === "2" ? 1 : null;
      if (e.key === "\\" || e.code === "Backslash") {
        e.preventDefault();
        updateView(id, (v) => groups.splitActive(v, homeOf(id)));
      } else if (g !== null) {
        e.preventDefault();
        updateView(id, (v) => groups.focusGroup(v, g));
        setTimeout(() => document.querySelector<HTMLElement>(`.editor-group[data-group="${g}"] .cm-content`)?.focus(), 30);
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

  const documentView = (id: string, onOpen: (path: string) => void) => {
    if (id === BROWSER_PANE) return <BrowserPane url={view.browserUrl ?? ""} onUrl={(browserUrl) => setCurrentView((v) => ({ ...v, browserUrl }))} />;
    const spec = parseDiffTab(id);
    if (spec) return <DiffView spec={spec} key={id} onOpen={onOpen} onReviewed={child ? undefined : reviewed} />;
    if (child) return <RepoView repo={child.repo} path={id} key={id} />;
    return <NoteView path={id} key={id} onOpen={onOpen} onNewWork={newWork} />;
  };

  /** グループの中身。ノートの中のリンクはそのグループに開く（押したときにそのグループを選んでいる） */
  const groupBody = (g: Group) => {
    const id = groups.activeOf(view, g);
    const onOpen = child ? openRepoFile : openFile;
    if (g === 0 && child && !id) {
      return <ChildHome child={child} info={sessions} onWiki={openFile} onTerminal={openTerm} onFinish={(o) => finishChild(child, o)} />;
    }
    if (g === 0 && isWiki && id === HOME) return <Home onOpen={openFile} review={reviewCount} onReview={showReview} />;
    return id ? documentView(id, onOpen) : null;
  };

  const tabLabelOf = (t: string) => (t === BROWSER_PANE ? "ブラウザ" : tabLabel(t));
  const editorGroup = (g: Group) => (
    <EditorGroup
      g={g}
      split={split}
      focused={focus === g}
      home={g === 0 ? { id: homeTab, label: isWiki ? "ホーム" : "概要" } : undefined}
      tabs={groups.tabsOf(view, g)}
      active={groups.activeOf(view, g)}
      label={tabLabelOf}
      drag={drag}
      onDrag={setDrag}
      find={find?.group === g ? find : null}
      onFindClose={() => setFindBar(null)}
      onShow={(t) => setCurrentView((v) => groups.show(v, g, t, homeTab))}
      onClose={(t) => setCurrentView((v) => groups.close(v, g, t, homeTab))}
      onFocus={() => focus !== g && setCurrentView((v) => groups.focusGroup(v, g))}
      onSplit={() => setCurrentView((v) => groups.splitActive(groups.focusGroup(v, g), homeTab))}
      onDropTabs={(d, index) => {
        setDrag(null);
        setCurrentView((v) => groups.move(v, d.id, d.from, g, homeTab, index));
      }}
      onDropBody={(d, how) => {
        setDrag(null);
        setCurrentView((v) => groups.move(v, d.id, d.from, how === "split" ? 1 : g, homeTab));
      }}
      actions={(g === 1 || !split) && (
        <button class="btn small" aria-pressed={groups.tabsOf(view, 1).includes(BROWSER_PANE) || view.tabs.includes(BROWSER_PANE)}
          onClick={() => setCurrentView((v) => (v.tabs.includes(BROWSER_PANE) ? groups.show(v, 0, BROWSER_PANE, homeTab) : groups.show(v, 1, BROWSER_PANE, homeTab)))}>
          ブラウザ
        </button>
      )}
    >
      {groupBody(g)}
    </EditorGroup>
  );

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
        <button class={`toggle${layout.ai && layout.term ? " on" : ""}`} onClick={toggleAi}>
          AI の作業
        </button>
      </header>
      <div class="body">
        <nav class="activity">
          <button class={`act-btn${left === "files" ? " on" : ""}`} title="エクスプローラー" onClick={() => setLeft("files")}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
          </button>
          {cur !== NEW && (
            <button class={`act-btn${left === "search" ? " on" : ""}`} title="検索（Ctrl/⌘+Shift+F）" onClick={() => (setLeft("search"), setSearchStamp(Date.now()))}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M15 15l5.5 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
            </button>
          )}
          {child && (
            <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴" onClick={() => setLeft("git")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
              {(repoChanges?.changes.length ?? 0) > 0 && <span class="act-badge" title={`この作業で変わったファイル ${repoChanges?.changes.length}件`}>{repoChanges?.changes.length}</span>}
            </button>
          )}
          {isWiki && (
            <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴" onClick={() => setLeft("git")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
              {changeCount > 0 && (
                <span class={`act-badge${unsaved || reviewCount ? " warn" : ""}`} title={`AI の確認待ち ${reviewCount}件・コミットしていない変更 ${git?.changes.length ?? 0}件・未保存 ${unsaved}件`}>
                  {changeCount}
                </span>
              )}
            </button>
          )}
        </nav>
        {cur !== NEW && left === "search" ? (
          <SearchPanel key={sessionKey} session={sessionKey} stamp={searchStamp} onOpen={child ? openRepoFile : openFile} />
        ) : child ? (
          left === "git" ? (
            <RepoGitPanel child={child} data={repoChanges} activePath={childFile} view={gitView(view.gitView)} onView={(g) => updateView(cur, (x) => ({ ...x, gitView: g }))} onDiff={openRepoDiff} />
          ) : (
            <RepoExplorer child={child} info={sessions} activePath={childFile} activeTab={view.active || null} changes={repoChanges} onOpen={openRepoFile} onDiff={openRepoDiff} />
          )
        ) : left === "files" || !isWiki ? (
          <Explorer activePath={activeFile} activeTab={view.active} onOpen={openFile} onDiff={openDiff} />
        ) : (
          <GitPanel activePath={activeFile} onDiff={openDiff} view={gitView(view.gitView)} onView={setGitView} />
        )}
        <div class="center">
          {quick && cur !== NEW && <QuickOpen key={sessionKey} session={sessionKey} onOpen={child ? openRepoFile : openFile} onClose={() => setQuick(false)} />}
          {notice && (
            <div class={`app-notice${notice.warn ? " warn" : ""}`}>
              <span class="fill">{notice.text}</span>
              <button class="link" onClick={() => setNotice(null)} title="閉じる">
                ×
              </button>
            </div>
          )}
          {cur === NEW ? (
            <main class="main">
              <NewSession key={newFrom?.at ?? 0} info={sessions} onCreated={created} onRecorded={() => switchTo(WIKI)} title={newFrom?.title} related={newFrom?.related} />
            </main>
          ) : (
            <EditorSplit left={editorGroup(0)} right={split ? editorGroup(1) : undefined} ratio={view.splitRatio ?? 50}
              onRatio={(splitRatio) => setCurrentView((v) => ({ ...v, splitRatio }))} />
          )}
          {(layout.term || termMounted) && (
            <TerminalPanel
              open={!!layout.term}
              height={layout.termH ?? 320}
              only={child ? [child.term] : undefined}
              active={child ? child.term : (view.termTab ?? null)}
              onActive={(id) => !child && updateView(WIKI, (v) => ({ ...v, termTab: id }))}
              onHeight={(h) => setLayout((l) => ({ ...l, termH: h }))}
              onClose={toggleTerm}
              side={
                layout.ai && (
                  <SidePane width={layout.aiW ?? 300} onWidth={(w) => setLayout((l) => ({ ...l, aiW: w }))}>
                    <AiPanel current={cur === NEW ? "" : isWiki ? "wiki" : cur} onClose={toggleAi} onOpen={openAiSession} onOpenFile={openFile} />
                  </SidePane>
                )
              }
            />
          )}
        </div>
        <SidePane width={layout.rightW ?? 320} onWidth={(w) => setLayout((l) => ({ ...l, rightW: w }))}>
          <RightSidebar onOpen={openFile} onOpenAi={openAiSession} activePath={activeFile} />
        </SidePane>
      </div>
      <StatusBar
        connected={connected}
        wiki={wiki}
        mirror={mirror}
        unsaved={unsaved}
        onUnsaved={() => (switchTo(WIKI), setLeft("git"))}
        onRunMirror={() => api.runMirror().then(refreshMirror)}
        onOpen={openFile}
      />
    </div>
  );
}

/** セッションのタブの印：応答中（青）・許可待ち（橙）。入力待ち・未起動は出さない */
function AiDot({ state }: { state: AiState | null }) {
  if (state !== "running" && state !== "waiting") return null;
  return <span class={`ai-dot ${state}`} title={`AI：${STATE_LABEL[state]}`} />;
}
