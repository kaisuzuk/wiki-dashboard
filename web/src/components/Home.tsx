import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api, ConflictError, lintApi, type LintIssue } from "../api";
import { reveal } from "../search";
import { choices, dateChange, inventory, setFields, type Change, type FixGroup } from "../inventory";
import { events } from "../events";
import { addDays, DAYS, md, readItems, RULES, triage, type Entry, type HomeFile, type Line, type Triage } from "../home";
import { sortWithClaude, useTweets } from "../tweets";
import { ymd } from "../worklog";

type Props = { onOpen: (path: string) => void; onOpenBeside?: (path: string) => void; review?: number; onReview?: () => void };

const WATCH = /^(1_daily|2_projects|3_tasks|4_incidents|5_notes)\//;
const WEEKDAY = "日月火水木金土";
const dow = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, dd).getDay()];
};

export function Home({ onOpen, onOpenBeside, review = 0, onReview }: Props) {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [lint, setLint] = useState<LintIssue[]>([]);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));

  useEffect(() => {
    let timer: number | undefined;
    const load = () => (
      lintApi.all().then(setLint, () => undefined),
      api.home(addDays(ymd(new Date()), -DAYS.dailyLookback)).then(
        (r) => (setFiles(r.files), setError(false), setToday(ymd(new Date()))),
        () => setError(true),
      ));
    load();
    const off = events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => WATCH.test(c.path))) {
        clearTimeout(timer);
        timer = window.setTimeout(load, 300);
      }
    });
    const tick = setInterval(() => setToday(ymd(new Date())), 60_000);
    return () => (off(), clearTimeout(timer), clearInterval(tick));
  }, []);

  const tweets = useTweets();
  const unsorted = (tweets ?? []).filter((t) => !t.to).length;
  const items = useMemo(() => (files ? readItems(files, today) : []), [files, today]);
  const t = useMemo(() => triage(items, today), [items, today]);
  const fixes = useMemo(() => inventory(items, today, lint), [items, today, lint]);
  const [, m, d] = today.split("-").map(Number);
  const p = { t, today, loaded: !!files, onOpen, onOpenBeside: onOpenBeside ?? onOpen, fixes };

  return (
    <div class="home">
      <header class="home-head">
        <h1 class="home-date">
          {m}月{d}日<span class="home-dow">（{dow(today)}）</span>
        </h1>
        <p class="home-summary">{files ? summary(t) : "読み込み中…"}</p>
        {unsorted > 0 && (
          <button class="home-ai tw-has" title="Wiki の Claude と1件ずつ整理する" onClick={() => sortWithClaude()}>
            未整理のつぶやき {unsorted}件
          </button>
        )}
        <button class={`home-ai${review ? " has" : ""}`} onClick={onReview}>
          AI の確認待ち {review}件
        </button>
      </header>
      {error && <p class="note-error">タスクと案件を読み込めませんでした</p>}
      <Board {...p} />
    </div>
  );
}

function summary(t: Triage): string {
  const a = t.attention.length;
  const n = t.today.filter((l) => l.item.status !== "done").length;
  return `今日やるのは${n}件。${a ? `先に片づけるものが${a}件あります。` : "先に片づけるものはありません。"}`;
}

type ViewProps = { t: Triage; today: string; loaded: boolean; onOpen: (p: string) => void; onOpenBeside: (p: string) => void; fixes: FixGroup[] };

const RULE_OF = {
  attention: [RULES.due.rule.replace(/のうち.*$/, "のうち、期限を過ぎたもの"), RULES.check.rule, RULES.stalled.rule],
  today: ["今やること（" + RULES.now.rule + "）と、今日が期限・今日の作業ログに出てきたタスク"],
  waiting: [RULES.waiting.rule + "。確認日が来たものは「先に片づける」へ"],
  projects: [RULES.projects.rule],
} as const;

/**
 * 1画面に収まるホーム。左に「今日やる」と「待っているもの・動いている案件」、右に「先に片づける」。
 * 列の高さから各まとまりに出せる行数を決め、入らない分は「ほか N件」にまとめる。押すとそのまとまりの枠の中だけで全部を見られる。
 */
/** 棚卸を開いているか（ノートを開いてホームに戻っても棚卸のまま） */
let sortingOpen = false;

function Board({ t, today, loaded, onOpen, onOpenBeside, fixes }: ViewProps) {
  const [sorting, setSortingState] = useState(sortingOpen);
  const setSorting = (v: boolean) => setSortingState((sortingOpen = v));
  const nFix = new Set(fixes.flatMap((g) => g.fixes.map((f) => f.item.path))).size;
  const row = { onOpen };
  const lines = (ls: Line[]) => ls.map((l) => <Row key={l.item.path} line={l} {...row} />);
  const [left, leftH] = useHeight();
  const [right, rightH] = useHeight();
  const head = HEAD_H;
  // 左の列：今日やると、待っているもの・動いている案件で行数を分ける
  const avail = Math.max(2, Math.floor((leftH - 2 * head - GAP_H) / ROW_H));
  const needT = Math.max(1, t.today.length);
  const needP = Math.max(1, t.waiting.length, t.projects.length);
  let limP = needP;
  let limT = needT;
  if (needT + needP > avail) {
    limP = Math.min(needP, Math.max(3, Math.floor(avail * 0.35)));
    limT = Math.max(1, avail - limP);
    if (limT > needT) (limP += limT - needT), (limT = needT);
  }
  const limA = Math.max(1, Math.floor((rightH - head - ATTN_PAD) / ROW_H));
  const common = { loaded };
  return (
    <div class="board">
      <div class="board-main">
        <div class="board-col" ref={left}>
          <Block title="今日やる" n={t.today.length} rules="today" limit={limT} {...common} empty="ありません">
            {lines(t.today)}
          </Block>
          <div class="board-pair">
            <Block title="待っているもの" n={t.waiting.length} rules="waiting" limit={limP} {...common} empty="なし">
              {lines(t.waiting)}
            </Block>
            <Block title="動いている案件" n={t.projects.length} rules="projects" limit={limP} {...common} empty="なし">
              {t.projects.map((e) => (
                <Project key={e.item.path} e={e} onOpen={onOpen} />
              ))}
            </Block>
          </div>
        </div>
        <div class="board-col" ref={right}>
          {sorting ? (
            <Inventory groups={fixes} today={today} onOpen={onOpenBeside} onClose={() => setSorting(false)} />
          ) : (
            <Block
              cls="attention"
              title="先に片づける"
              n={t.attention.length}
              rules="attention"
              limit={limA}
              {...common}
              empty="ありません"
              action={nFix > 0 && <button class="fold" onClick={() => setSorting(true)}>棚卸 {nFix}件</button>}
            >
              {lines(t.attention)}
            </Block>
          )}
        </div>
      </div>
    </div>
  );
}

// 行・見出しの高さ（app.css と合わせる）
const ROW_H = 34;
const HEAD_H = 30;
const GAP_H = 18;
const ATTN_PAD = 20;

/** 要素の高さを見張る */
function useHeight(): [(el: HTMLDivElement | null) => void, number] {
  const [h, setH] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const set = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(() => setH(el.clientHeight));
    ro.current.observe(el);
  }, []);
  return [set, h];
}

/** 見出しと、limit 行までの一覧。入らない分は「ほか N件」。押すと limit 行の高さのまま枠の中でスクロールして全部を見られる。 */
function Block(p: { cls?: string; title: string; n: number; rules: keyof typeof RULE_OF; limit: number; loaded: boolean; empty: string; children: ComponentChildren[]; action?: ComponentChildren }) {
  const [all, setAll] = useState(false);
  const items = p.children;
  const over = !all && items.length > p.limit;
  const shown = over ? items.slice(0, Math.max(0, p.limit - 1)) : items;
  return (
    <section class={`block ${p.cls ?? ""}`}>
      <h2 title={RULE_OF[p.rules].join("\n")}>
        {p.title}
        <span class="n">{p.n}</span>
        {all && items.length > p.limit && (
          <button class="fold" onClick={() => setAll(false)}>
            たたむ
          </button>
        )}
        {p.action}
      </h2>
      {p.loaded && p.n === 0 && <p class="empty">{p.empty}</p>}
      <ul class={`rows${all ? " all" : ""}`} style={all ? { maxHeight: `${p.limit * ROW_H}px` } : undefined}>
        {shown}
        {over && (
          <li class="row more">
            <button onClick={() => setAll(true)}>ほか {items.length - shown.length}件を表示</button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** 1件の行。どこでも同じ形：題名 ・ 理由や補足（1行）。押すとノートを開く */
function Row({ line: { item: i, note, warn }, onOpen }: { line: Line; onOpen: (p: string) => void }) {
  return (
    <li class={`row${i.status === "done" ? " done" : ""}`} title={note ? `${i.title}：${note}` : i.title}>
      <button class="row-title" onClick={() => onOpen(i.path)}>
        {i.title}
      </button>
      <span class={`row-note${warn ? " warn" : ""}`}>{note}</span>
    </li>
  );
}

function Project({ e, onOpen }: { e: Entry; onOpen: (p: string) => void }) {
  const pg = e.progress!;
  return (
    <li class="row" title={`${e.item.title}：${pg.done}/${pg.total} 完了${pg.next ? `、次の期限 ${md(pg.next)}` : ""}`}>
      <button class="row-title" onClick={() => onOpen(e.item.path)}>
        {e.item.title}
      </button>
      <span class="row-note">{pg.next ? `次 ${md(pg.next)}` : ""}</span>
      <span class="meter">
        <span style={{ width: `${pg.total ? (pg.done / pg.total) * 100 : 0}%` }} />
      </span>
      <span class="meter-n">
        {pg.done}/{pg.total}
      </span>
    </li>
  );
}

/** 冒頭の管理情報を書き換える（ほかで変わっていたら読み直して3回まで） */
async function writeFields(path: string, change: Change) {
  for (let n = 0; n < 3; n++) {
    const f = await api.read(path);
    try {
      await api.write(path, setFields(f.text, change), f.hash);
      return;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
  }
  throw new Error("conflict");
}

/**
 * 要確認の棚卸：先に片づけるの枠の中で、直し方ごとのまとまりに並べて1件ずつ、または選んだものをまとめて片づける。
 */
function Inventory({ groups, today, onOpen, onClose }: { groups: FixGroup[]; today: string; onOpen: (p: string) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = (g: FixGroup, i: { path: string }) => `${g.kind}:${i.path}`;
  const apply = async (paths: string[], change: Change) => {
    setBusy(true);
    setError("");
    const failed: string[] = [];
    for (const p of paths) await writeFields(p, change).catch(() => failed.push(p));
    if (failed.length) setError(`${failed.length}件を書き換えられませんでした`);
    setPicked(new Set());
    setBusy(false);
  };
  const actions = (g: FixGroup, paths: string[]) => (
    <span class="inv-actions">
      {choices(g.kind, today).map((c) => (
        <button key={c.label} disabled={busy || !paths.length} onClick={() => apply(paths, c.change)}>
          {c.label}
        </button>
      ))}
      {g.kind !== "status" && (
        <input
          type="date"
          disabled={busy || !paths.length}
          min={today}
          onChange={(e) => {
            const v = (e.target as HTMLInputElement).value;
            const c = v && dateChange(g.kind, v);
            if (c) apply(paths, c);
          }}
        />
      )}
    </span>
  );
  return (
    <section class="block attention inventory">
      <h2>
        棚卸
        <button class="fold" onClick={onClose}>
          戻る
        </button>
      </h2>
      {error && <p class="note-error">{error}</p>}
      {groups.length === 0 && <p class="empty">片づけるものはありません</p>}
      <div class="inv-body">
        {groups.map((g) => {
          const sel = g.fixes.filter((f) => picked.has(key(g, f.item))).map((f) => f.item.path);
          const all = sel.length === g.fixes.length;
          const toggle = (k: string[], on: boolean) =>
            setPicked((s) => {
              const n = new Set(s);
              k.forEach((x) => (on ? n.add(x) : n.delete(x)));
              return n;
            });
          return (
            <div class="inv-group" key={g.kind}>
              <div class="inv-head">
                <label>
                  {g.kind !== "lint" && <input type="checkbox" checked={all} onChange={() => toggle(g.fixes.map((f) => key(g, f.item)), !all)} />}
                  {g.label}
                  <span class="n">{g.fixes.length}</span>
                </label>
                {sel.length > 0 && (
                  <>
                    <span class="inv-sel">{sel.length}件を</span>
                    {actions(g, sel)}
                  </>
                )}
              </div>
              <ul>
                {g.fixes.map((f) => (
                  <li class="inv-row" key={f.item.path}>
                    {g.kind !== "lint" && (
                      <input type="checkbox" checked={picked.has(key(g, f.item))} onChange={(e) => toggle([key(g, f.item)], (e.target as HTMLInputElement).checked)} />
                    )}
                    <button
                      class="row-title"
                      title={f.item.path}
                      onClick={() => {
                        if (f.line) reveal(f.item.path, f.line, "");
                        onOpen(f.item.path);
                      }}
                    >
                      {f.item.title}
                    </button>
                    <span class="row-note warn" title={f.detail}>
                      {f.note}
                    </span>
                    {sel.length === 0 && g.kind !== "lint" && actions(g, [f.item.path])}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
