import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { api, baseName, diffTab, parseDiffTab, type DiffSpec, type MirrorStatus } from "./api";
import { DiffView, diffLabel } from "./components/DiffView";
import { GitPanel, gitView, type GitView } from "./components/GitPanel";
import { drafts } from "./drafts";
import { useGitStatus } from "./gitStatus";
import { events } from "./events";
import { Explorer } from "./components/Explorer";
import { moved as movedPath, under } from "./fileOps";
import { Home } from "./components/Home";
import { startWork } from "./recordWork";
import { NoteView } from "./components/NoteView";
import { RightSidebar } from "./components/RightSidebar";
import { StatusBar } from "./components/StatusBar";
import { TERM_FOCUS, TerminalPanel } from "./components/TerminalPanel";
import { AiPanel } from "./components/AiPanel";
import { SidePane } from "./components/SidePane";
import { STATE_LABEL, useAi } from "./ai";
import type { AiState } from "./api";
import { BROWSER_PANE, BrowserPane } from "./components/BrowserPane";
import { EditorSplit } from "./components/EditorSplit";
import { EditorGroup, type TabDrag } from "./components/EditorGroup";
import * as groups from "./groups";
import { QuickOpen } from "./components/QuickOpen";
import { SearchPanel } from "./components/SearchPanel";
import { recent } from "./search";
import { OPEN_PARENT, TWEET_FOCUS } from "./tweets";
import type { Group, Groups } from "./groups";
import { chord, chordPending, isMac, tabAction, type TabAction } from "./tabKeys";

const HOME = "home";
const WIKI = "wiki"; // 親セッション（Wiki）
const STORE_KEY = "wikidash.layout.term";
/** エディタのタブに移したターミナル */
const TERMINAL = "terminal:";
/** 左のグループの決まったタブ：Wiki の AI のターミナル。ホームやノートは右のグループに開く */
const FIXED = TERMINAL;
const MAC = isMac();

/** セッションごとの画面の状態（左右のエディターグループとそのタブ、左サイドバー、ターミナルのタブ） */
type View = Groups & {
  /** 左のグループの幅（%） */
  splitRatio?: number;
  browserUrl?: string;
  /** 左サイドバーの中身：エクスプローラー・変更と履歴・検索（null は閉じている） */
  left?: Left | null;
  /** 変更と履歴のどれを見ているか */
  gitView?: GitView;
  termTab?: string | null;
  /** 右のグループを全幅にするか（書かなければ、比較タブのときだけ全幅） */
  wide?: boolean;
};

/** ターミナルとノートの並べ方：左右・上下・1つ（どちらか一方を全体に出す） */
type Arrange = "row" | "col" | "one";
const ARRANGES: { id: Arrange; label: string; title: string }[] = [
  { id: "row", label: "左右", title: "ターミナルとノートを左右に並べる" },
  { id: "col", label: "上下", title: "ノートを上、ターミナルを下に並べる" },
  { id: "one", label: "1つ", title: "ターミナルかノートの一方だけを出す" },
];

type Layout = {
  right: boolean;
  arrange?: Arrange;
  /** 上下に並べたときのノートの高さ（%） */
  colRatio?: number;
  /** 右の「AI の作業」パネル */
  ai?: boolean;
  term?: boolean;
  termH?: number;
  /** 右サイドバーと「AI の作業」の幅（px） */
  rightW?: number;
  aiW?: number;
  /** 今の画面：wiki・new */
  current?: string;
  views: Record<string, View>;
};

type Left = "files" | "git" | "search";
const emptyView = (id: string): View => ({ tabs: [], active: id === WIKI ? FIXED : "" });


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
  const [unsaved, setUnsaved] = useState(drafts.all().length);
  /** タスクノートの「新しい作業」から：作業名と関連を入れて新しい作業の画面を開く */
  const aiItems = useAi();
  const aiOf = (session: string): AiState | null => {
    const xs = aiItems.filter((i) => i.session === session).map((i) => i.state);
    return xs.includes("waiting") ? "waiting" : xs.includes("running") ? "running" : xs.includes("idle") ? "idle" : null;
  };
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const aiItemsRef = useRef(aiItems);
  aiItemsRef.current = aiItems;
  const currentRef = useRef(layout.current ?? WIKI);
  currentRef.current = layout.current ?? WIKI;
  /** キー操作の対象の画面 */
  const curRef = useRef(WIKI);

  /** AI の応答が終わった・許可を待っているとき、ブラウザの通知で知らせる（画面を見ていないときと、別のセッションを見ているとき） */
  const notifyAi = (term: string, state: AiState, notice: string) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const it = aiItemsRef.current.find((i) => i.term === term);
    const viewing = it && document.visibilityState === "visible" && currentRef.current === WIKI;
    if (viewing) return;
    const title = it ? `「${it.title}」の ${it.agent}` : "AI";
    const n = new Notification(state === "waiting" ? `${title}が許可を待っています` : `${title}が応答を終えました`, { body: notice || it?.prompt || "", tag: term });
    n.onclick = () => {
      window.focus();
      if (it) openAiSession(it.term);
      n.close();
    };
  };

  /** ターミナルを出す：左のグループの決まったタブ */
  const showTerm = (l: Layout, termTab?: string): Layout => {
    const w = l.views[WIKI] ?? emptyView(WIKI);
    const v = termTab ? { ...w, termTab } : w;
    return { ...l, current: WIKI, views: { ...l.views, [WIKI]: { ...groups.show(v, 0, TERMINAL, FIXED), wide: false } } };
  };

  /** 外の作業が終わったら（ai_cli.py done）：Wiki に戻り、報告を受け取った親の AI のターミナルを開く */
  /** 親の Claude のターミナルを開く（つぶやきの整理） */
  const openParent = () => {
    setLayout((l) => showTerm(l, "claude"));
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
  };
  useEffect(() => {
    window.addEventListener(OPEN_PARENT, openParent);
    return () => window.removeEventListener(OPEN_PARENT, openParent);
  }, []);

  const workDone = (ev: { title: string; outcome: "done" | "paused"; report: boolean; delivered: boolean }) => {
    setLayout((l) => showTerm(l, "claude"));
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
      if (ev.type === "work-done") workDone(ev);
      if (ev.type === "ai" && ev.prev === "running" && (ev.state === "idle" || ev.state === "waiting")) notifyAi(ev.term, ev.state, ev.notice);
    });
    return () => {
      offState();
      off();
    };
  }, [refreshMirror]);

  // --- 画面 ---
  const cur = WIKI;
  const view: View = layout.views[cur] ?? emptyView(cur);
  curRef.current = cur;
  const isWiki = cur === WIKI;

  const updateView = (id: string, fn: (v: View) => View) =>
    setLayout((l) => ({ ...l, views: { ...l.views, [id]: fn(l.views[id] ?? emptyView(id)) } }));
  const setCurrentView = (fn: (v: View) => View) => updateView(cur, fn);

  /** 画面を切り替える */
  const switchTo = (id: string) => setLayout((l) => ({ ...l, current: id }));
  /** タスク・案件のノートの「作業を始める」：そのノートの名前で今日の Daily に記録を始める */
  const newWork = async (title: string, related: string) => {
    const ok = await startWork(title, related).catch(() => false);
    if (!ok) setNotice({ text: "作業記録を始められませんでした", warn: true });
  };

  /** Wiki のノートや比較・ホームを右のグループに開く（左はターミナル）。左に移したタブならそこで出す */
  const showRight = (v: View, id: string): View => (v.tabs.includes(id) ? groups.show(v, 0, id, FIXED) : { ...groups.show(v, 1, id, FIXED), wide: undefined });
  const openFile = (path: string) =>
    setLayout((l) => ({ ...l, current: WIKI, views: { ...l.views, [WIKI]: showRight(l.views[WIKI] ?? emptyView(WIKI), path) } }));
  const openBeside = openFile;
  const showHome = () => openFile(HOME);

  const openDiff = (spec: DiffSpec) => {
    const id = diffTab(spec);
    // 同じファイルの同じ種類の比較タブは1つにする（新しい方に置き換える）
    setLayout((l) => {
      const v = l.views[WIKI] ?? emptyView(WIKI);
      const same = (t: string) => {
        const s = parseDiffTab(t);
        return !!s && s.kind === spec.kind && s.path === spec.path;
      };
      const next = groups.isSplit(v) || v.tabs.some(same) ? groups.replaceOrOpen(groups.focusGroup(v, 1), id, same, FIXED) : showRight(v, id);
      return { ...l, current: WIKI, views: { ...l.views, [WIKI]: { ...next, wide: undefined } } };
    });
  };

  const split = groups.isSplit(view);
  /** 右を全幅にしているか（比較タブは初めから全幅。ターミナルを出すと並べる） */
  const arrange: Arrange = layout.arrange ?? "row";
  const wide = split && arrange === "row" && (view.wide ?? !!parseDiffTab(groups.activeOf(view, 1)));
  const focus: Group = groups.focusOf(view);
  /** 全体に出すグループ（1つのときは選んでいる側、左右で広げたときは右） */
  const only: Group | null = !split ? null : arrange === "one" ? focus : wide ? 1 : null;
  const shown = groups.focusedActive(view);
  const shownRight = groups.activeOf(view, 1) || (view.active === HOME ? HOME : "");
  const activeSpec = parseDiffTab(shown);
  const activeFile = !isWiki || shown === HOME || shown === BROWSER_PANE || shown === TERMINAL ? null : activeSpec ? activeSpec.path : shown;
  const left = view.left ?? null;
  const setLeft = (v: Left | null) => updateView(WIKI, (x) => ({ ...x, left: v }));
  /** アクティビティバー：選んでいるものをもう一度押すと左サイドバーを閉じる */
  const pickLeft = (v: Left) => updateView(WIKI, (x) => ({ ...x, left: x.left === v ? null : v }));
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

  const homeTab = FIXED;
  /** どのグループからも閉じる */
  const closeTab = (path: string) => setCurrentView((v) => groups.closeEverywhere(v, path, homeTab));
  const [drag, setDrag] = useState<TabDrag | null>(null);
  /** ファイル内の検索の欄（開いているグループ）・ファイル名で開く・全文検索のパネルを開き直した印 */
  const [find, setFindBar] = useState<{ group: Group; replace: boolean; stamp: number } | null>(null);
  const [quick, setQuick] = useState(false);
  const [searchStamp, setSearchStamp] = useState(0);
  const sessionKey = "wiki";
  // 最近開いたノート（ファイル名で開くの空のときに出す）
  useEffect(() => {
    if (shown && shown !== HOME && shown !== BROWSER_PANE && shown !== TERMINAL && !parseDiffTab(shown)) recent.add(sessionKey, shown);
  }, [sessionKey, shown]);
  /** キー操作から今の画面を見る */
  const keyState = useRef({ view, focus, cur });
  keyState.current = { view, focus, cur };

  /** AI の作業はターミナルの右に出す */
  const toggleAi = () => setLayout((l) => (l.ai && termShown(l) ? { ...l, ai: false } : { ...showTerm(l), ai: true }));
  /** AI の作業パネルから：Wiki に切り替えて、その AI のターミナルを開く */
  const openAiSession = (term: string) => {
    setLayout((l) => showTerm(l, term));
    setTimeout(() => window.dispatchEvent(new Event(TERM_FOCUS)), 80);
  };
  /** 上部の「ターミナル」・Ctrl+`：左のターミナルを出す */
  const toggleTerm = () => setLayout((l) => showTerm(l));

  // タブの操作のキー（VS Code と同じ。tabKeys.ts）
  /** 閉じたタブ（Ctrl/⌘+Shift+T で開き直す。新しいものが最後） */
  const closedRef = useRef<string[]>([]);
  /** 最近表示した順のタブ（Ctrl+Tab）と、Ctrl を押したまま順にたどっている途中の並び */
  const mruRef = useRef<string[]>([]);
  const recentWalk = useRef<{ list: string[]; i: number } | null>(null);
  useEffect(() => {
    if (!shown || recentWalk.current) return;
    mruRef.current = [shown, ...mruRef.current.filter((t) => t !== shown)].slice(0, 50);
  }, [shown]);
  const remember = (t: string) => {
    if (t === FIXED) return;
    closedRef.current = [...closedRef.current.filter((x) => x !== t), t].slice(-30);
  };
  const focusEditor = (g: Group) =>
    setTimeout(() => document.querySelector<HTMLElement>(`.editor-group[data-group="${g}"] .cm-content`)?.focus(), 30);
  const runTab = (a: TabAction) => {
    const v = keyState.current.view;
    const g = groups.focusOf(v);
    const active = groups.activeOf(v, g);
    let next: View = v;
    if (a.t === "close") {
      if (!active || (g === 0 && active === FIXED)) return;
      remember(active);
      next = groups.close(v, g, active, FIXED);
    } else if (a.t === "closeAll") {
      groups.tabsOf(v, g).forEach(remember);
      next = groups.closeAll(v, FIXED);
    } else if (a.t === "reopen") {
      const open = new Set([...v.tabs, ...(v.tabs2 ?? [])]);
      let id: string | undefined;
      while ((id = closedRef.current.pop()) && open.has(id));
      if (!id) return;
      next = groups.open(v, id, FIXED);
    } else if (a.t === "cycle") next = groups.cycle(v, a.dir, FIXED);
    else if (a.t === "nth") next = groups.nth(v, a.n, FIXED);
    else if (a.t === "shift") next = groups.shift(v, a.dir, FIXED);
    else if (a.t === "side") next = groups.toSide(v, a.dir, FIXED);
    else if (a.t === "home") {
      next = showRight(v, HOME);
      if (next === v) return;
      updateView(curRef.current, () => next);
      setTimeout(() => (document.activeElement as HTMLElement | null)?.blur?.(), 0);
      return;
    }
    else if (a.t === "recent") {
      if (!recentWalk.current) {
        const order = groups.orderOf(v, g, FIXED);
        const list = [...mruRef.current.filter((t) => order.includes(t)), ...order.filter((t) => !mruRef.current.includes(t))];
        recentWalk.current = { list, i: Math.max(0, list.indexOf(active)) };
      }
      const w = recentWalk.current;
      if (w.list.length < 2) return;
      w.i = (w.i + a.dir + w.list.length) % w.list.length;
      next = groups.show(v, g, w.list[w.i], FIXED);
    }
    if (next === v) return;
    updateView(curRef.current, () => next);
    focusEditor(groups.focusOf(next));
  };
  const runTabRef = useRef(runTab);
  runTabRef.current = runTab;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "`") {
        e.preventDefault();
        toggleTerm();
        return;
      }
      const inTerm = !!(e.target as Element | null)?.closest?.(".term-panel, .xterm");
      const pending = chordPending();
      const act = tabAction(e, MAC, pending, inTerm);
      if (pending && !["Control", "Meta", "Shift", "Alt"].includes(e.key)) chord.at = 0;
      if (act) {
        e.preventDefault();
        if (act.t === "chord") chord.at = Date.now();
        else runTabRef.current(act);
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (inTerm) return;
      const id = curRef.current;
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
      if (key === "b") {
        e.preventDefault();
        updateView(id, (v) => ({ ...v, left: v.left ? null : "files" }));
        return;
      }
      if (key === "i") {
        e.preventDefault();
        window.dispatchEvent(new Event(TWEET_FOCUS));
        return;
      }
      if (key === "f" || key === "h") {
        const { view: v, focus: f } = keyState.current;
        const inEditor = (e.target as Element | null)?.closest?.(".editor-group");
        const g: Group = inEditor ? (Number(inEditor.getAttribute("data-group")) as Group) : f;
        const shownTab = groups.activeOf(v, g);
        if (!shownTab || shownTab === HOME || shownTab === BROWSER_PANE || shownTab === TERMINAL) return;
        e.preventDefault();
        setFindBar({ group: g, replace: key === "h", stamp: Date.now() });
        return;
      }
      // エディターグループ：Ctrl/⌘+\ で右に分割、Ctrl/⌘+1・2 で左右を切り替える（ターミナルの中では使わない）
      const g = e.key === "1" ? 0 : e.key === "2" ? 1 : null;
      if (e.key === "\\" || e.code === "Backslash") {
        e.preventDefault();
        updateView(id, (v) => (groups.focusedActive(v) === TERMINAL ? v : groups.splitActive(v, FIXED)));
      } else if (g !== null) {
        e.preventDefault();
        updateView(id, (v) => ({ ...groups.focusGroup(v, g), ...(g === 0 ? { wide: false } : {}) }));
        focusEditor(g);
      }
    };
    // Ctrl を離したら Ctrl+Tab でたどった先を最近表示したタブにする
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== "Control" || !recentWalk.current) return;
      const { list, i } = recentWalk.current;
      recentWalk.current = null;
      mruRef.current = [list[i], ...mruRef.current.filter((t) => t !== list[i])];
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const tabLabel = (t: string) => {
    const spec = parseDiffTab(t);
    return spec ? <span class="tab-diff">{diffLabel(spec)}</span> : baseName(t);
  };

  const documentView = (id: string, onOpen: (path: string) => void) => {
    if (id === BROWSER_PANE) return <BrowserPane url={view.browserUrl ?? ""} onUrl={(browserUrl) => setCurrentView((v) => ({ ...v, browserUrl }))} />;
    const spec = parseDiffTab(id);
    if (spec) return <DiffView spec={spec} key={id} onOpen={onOpen} onReviewed={reviewed} />;
    return <NoteView path={id} key={id} onOpen={onOpen} onNewWork={newWork} />;
  };

  /** グループの中身。ノートの中のリンクはそのグループに開く（押したときにそのグループを選んでいる） */
  const groupBody = (g: Group) => {
    const id = groups.activeOf(view, g);
    const onOpen = openFile;
    if (isWiki && id === HOME) return <Home onOpen={openFile} onOpenBeside={openBeside} review={reviewCount} onReview={showReview} />;
    if (id === TERMINAL) return terminal("editor");
    return id ? documentView(id, onOpen) : null;
  };

  const tabLabelOf = (t: string) => (t === BROWSER_PANE ? "ブラウザ" : t === HOME ? "ホーム" : tabLabel(t));
  const editorGroup = (g: Group) => (
    <EditorGroup
      g={g}
      split={split}
      focused={focus === g}
      home={g === 0 ? { id: homeTab, label: "ターミナル" } : undefined}
      tabs={groups.tabsOf(view, g)}
      active={groups.activeOf(view, g)}
      label={tabLabelOf}
      drag={drag}
      onDrag={setDrag}
      find={find?.group === g ? find : null}
      onFindClose={() => setFindBar(null)}
      onShow={(t) => setCurrentView((v) => groups.show(v, g, t, homeTab))}
      onClose={(t) => {
        remember(t);
        setCurrentView((v) => groups.close(v, g, t, homeTab));
      }}
      onFocus={() => focus !== g && setCurrentView((v) => groups.focusGroup(v, g))}
      onSplit={() => setCurrentView((v) => (groups.activeOf(v, g) === TERMINAL ? v : groups.splitActive(groups.focusGroup(v, g), homeTab)))}
      onDropTabs={(d, index) => {
        setDrag(null);
        setCurrentView((v) => groups.move(v, d.id, d.from, g, homeTab, index));
      }}
      onDropBody={(d, how) => {
        setDrag(null);
        setCurrentView((v) => groups.move(v, d.id, d.from, how === "split" ? 1 : g, homeTab));
      }}
      actions={<>
        {arrange === "one" && split && g === 0 && (
          <button class="btn small" title="ノートに切り替える（Ctrl/⌘+2）" onClick={() => setCurrentView((v) => groups.focusGroup(v, 1))}>
            {tabLabelOf(groups.activeOf(view, 1))} ›
          </button>
        )}
        {arrange === "one" && split && g === 1 && (
          <button class="btn small" title="ターミナルに切り替える（Ctrl/⌘+1）" onClick={toggleTerm}>
            ‹ ターミナル
          </button>
        )}
        {g === 1 && arrange === "row" && (
          <button class="btn small" aria-pressed={wide} title={wide ? "ターミナルと並べる" : "ターミナルを隠して広げる"}
            onClick={() => setCurrentView((v) => ({ ...v, wide: !wide }))}>
            {wide ? "並べる" : "広げる"}
          </button>
        )}
        {(g === 1 || !split) && <button class="btn small" aria-pressed={groups.tabsOf(view, 1).includes(BROWSER_PANE) || view.tabs.includes(BROWSER_PANE)}
          onClick={() => setCurrentView((v) => (v.tabs.includes(BROWSER_PANE) ? groups.show(v, 0, BROWSER_PANE, homeTab) : groups.show(v, 1, BROWSER_PANE, homeTab)))}>
          ブラウザ
        </button>}
      </>}
    >
      {groupBody(g)}
    </EditorGroup>
  );

  /** ターミナル（下部パネルか、エディタのタブ） */
  const terminal = (place: "panel" | "editor") => (
    <TerminalPanel
      open
      place={place}
      height={layout.termH ?? 320}
      active={view.termTab ?? null}
      onActive={(id) => updateView(WIKI, (v) => ({ ...v, termTab: id }))}
      onHeight={(h) => setLayout((l) => ({ ...l, termH: h }))}
      onClose={toggleTerm}
      onOpenFile={openFile}
      side={
        layout.ai && (
          <SidePane width={layout.aiW ?? 300} onWidth={(w) => setLayout((l) => ({ ...l, aiW: w }))}>
            <AiPanel current={"wiki"} onClose={toggleAi} onOpen={openAiSession} onOpenFile={openFile} />
          </SidePane>
        )
      }
    />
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
        </nav>
        <span class="fill" />
        <span class="arrange" role="group" aria-label="並べ方">
          {ARRANGES.map((a) => (
            <button key={a.id} class={`toggle${arrange === a.id ? " on" : ""}`} title={a.title} onClick={() => setLayout((l) => ({ ...l, arrange: a.id }))}>
              {a.label}
            </button>
          ))}
        </span>
        <button class={`toggle${shownRight === HOME ? " on" : ""}`} onClick={showHome} title={MAC ? "⌘+Shift+H" : "Ctrl+Shift+H"}>
          ホーム
        </button>
        <button class={`toggle${termShown(layout) ? " on" : ""}`} onClick={toggleTerm} title="Ctrl+`">
          ターミナル
        </button>
        <button class={`toggle${layout.ai && termShown(layout) ? " on" : ""}`} onClick={toggleAi}>
          AI の作業
        </button>
      </header>
      <div class="body">
        <nav class="activity">
          <button class={`act-btn${left === "files" ? " on" : ""}`} title="エクスプローラー" onClick={() => pickLeft("files")}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
          </button>
          {(
            <button class={`act-btn${left === "search" ? " on" : ""}`} title="検索（Ctrl/⌘+Shift+F）" onClick={() => (pickLeft("search"), setSearchStamp(Date.now()))}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M15 15l5.5 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
            </button>
          )}
          {isWiki && (
            <button class={`act-btn${left === "git" ? " on" : ""}`} title="変更と履歴" onClick={() => pickLeft("git")}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="6" cy="18.5" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><circle cx="18" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M6 7.7v8.6M18 11.2c0 4-6 3-11 5.6" fill="none" stroke="currentColor" stroke-width="1.8" /></svg>
              {changeCount > 0 && (
                <span class={`act-badge${unsaved || reviewCount ? " warn" : ""}`} title={`AI の確認待ち ${reviewCount}件・コミットしていない変更 ${git?.changes.length ?? 0}件・未保存 ${unsaved}件`}>
                  {changeCount}
                </span>
              )}
            </button>
          )}
        </nav>
        {left === "search" ? (
          <SearchPanel key={sessionKey} session={sessionKey} stamp={searchStamp} onOpen={openFile} />
        ) : left === "files" ? (
          <Explorer
            activePath={activeFile}
            activeTab={view.active}
            onOpen={openFile}
            onDiff={openDiff}
            onRenamed={(from, to) => updateView(WIKI, (v) => groups.renameTabs(v, (t) => movedPath(t, from, to)))}
            onDeleted={(path) => updateView(WIKI, (v) => groups.closeWhere(v, (t) => under(t, path) || under(parseDiffTab(t)?.path ?? "", path), FIXED))}
          />
        ) : left === "git" ? (
          <GitPanel activePath={activeFile} onDiff={openDiff} view={gitView(view.gitView)} onView={setGitView} />
        ) : null}
        <div class="center">
          {quick && <QuickOpen key={sessionKey} session={sessionKey} onOpen={openFile} onClose={() => setQuick(false)} />}
          {notice && (
            <div class={`app-notice${notice.warn ? " warn" : ""}`}>
              <span class="fill">{notice.text}</span>
              <button class="link" onClick={() => setNotice(null)} title="閉じる">
                ×
              </button>
            </div>
          )}
          {arrange === "col" ? (
            <EditorSplit dir="col" left={split ? editorGroup(1) : editorGroup(0)} right={split ? editorGroup(0) : undefined}
              ratio={layout.colRatio ?? 55} onRatio={(colRatio) => setLayout((l) => ({ ...l, colRatio }))} />
          ) : (
            <EditorSplit left={editorGroup(0)} right={split ? editorGroup(1) : undefined} ratio={view.splitRatio ?? 50} only={only}
              onRatio={(splitRatio) => setCurrentView((v) => ({ ...v, splitRatio }))} />
          )}
        </div>
        <SidePane width={layout.rightW ?? 320} onWidth={(w) => setLayout((l) => ({ ...l, rightW: w }))}>
          <RightSidebar onOpen={openFile} onOpenAi={openAiSession} onHome={showHome} activePath={activeFile} />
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

/** 左のターミナルを表示しているか */
function termShown(l: Layout): boolean {
  return (l.views[WIKI]?.active ?? FIXED) === TERMINAL;
}

/** セッションのタブの印：応答中（青）・許可待ち（橙）。入力待ち・未起動は出さない */
function AiDot({ state }: { state: AiState | null }) {
  if (state !== "running" && state !== "waiting") return null;
  return <span class={`ai-dot ${state}`} title={`AI：${STATE_LABEL[state]}`} />;
}
