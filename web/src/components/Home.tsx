import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api, ConflictError, lintApi, type LintIssue } from "../api";
import { reveal } from "../search";
import { choices, dateChange, inventory, setFields, type Change, type FixGroup } from "../inventory";
import { events } from "../events";
import { addDays, DAYS, md, nextUp, readItems, RULES, triage, type Entry, type HomeFile, type Item, type Line, type Triage } from "../home";
import { startWork } from "../recordWork";
import { sortWithClaude, useTweets } from "../tweets";
import { baseTitle, dailyPath, relatedPaths, running, ymd } from "../worklog";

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
  // 記録中の作業（次の一手には出さない）
  const rec = useMemo(() => {
    const path = dailyPath(new Date(`${today}T12:00:00`));
    const f = files?.find((x) => x.path === path);
    const b = f ? running(f.text) : null;
    return b ? { title: baseTitle(b.title), related: relatedPaths(b.related, path) } : null;
  }, [files, today]);
  const skip = (i: Item) => !!rec && (rec.title === i.title || rec.related.includes(i.path));
  const next = useMemo(() => nextUp(t.today, today, skip), [t, today, rec]);
  const p = { t, today, loaded: !!files, onOpen, onOpenBeside: onOpenBeside ?? onOpen, fixes, next };

  return (
    <div class="home">
      <header class="home-head">
        <h1 class="home-date">
          {m}月{d}日<span class="home-dow">（{dow(today)}）</span>
        </h1>
        <div class="home-stats">{files ? <Stats t={t} /> : <span class="home-loading">読み込み中…</span>}</div>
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

/** 見出しの横の件数（今日やる・先に片づける・待ち） */
function Stats({ t }: { t: Triage }) {
  const n = t.today.filter((l) => l.item.status !== "done").length;
  return (
    <>
      <span class="stat">
        今日やる<b>{n}</b>
      </span>
      <span class={`stat${t.attention.length ? " warn" : ""}`}>
        先に片づける<b>{t.attention.length}</b>
      </span>
      <span class="stat">
        待ち<b>{t.waiting.length}</b>
      </span>
    </>
  );
}

/** 作業を始める（今日の Daily に記録を始める。関連はそのノート） */
const start = (i: Item) => startWork(i.title, i.path).catch(() => false);

/** 次の一手：今日やるの中でいちばん先に手を付けるもの。「ほかを選ぶ」で次の候補へ */
function NextUp({ next, onOpen, pick, setPick }: { next: Line[]; onOpen: (p: string) => void; pick: number; setPick: (n: number) => void }) {
  const l = next.length ? next[pick % next.length] : null;
  return (
    <div class={`next-up${l ? "" : " none"}`}>
      <span class="next-label">次の一手</span>
      {l ? (
        <>
          <button class="next-title" title={l.note} onClick={() => onOpen(l.item.path)}>
            {l.item.title}
          </button>
          {l.right && <span class={`next-due${l.level === "late" ? " late" : ""}`}>{l.right}</span>}
          <span class="next-why">{l.item.status === "doing" ? "進行中" : l.sub}</span>
          <button class="next-go" onClick={() => (setPick(0), start(l.item))}>
            ▶ 作業を始める
          </button>
          {next.length > 1 && (
            <button class="next-alt" onClick={() => setPick((pick + 1) % next.length)}>
              ほかを選ぶ ›
            </button>
          )}
        </>
      ) : (
        <span class="next-why">今日やるタスクはありません</span>
      )}
    </div>
  );
}

type ViewProps = { t: Triage; today: string; loaded: boolean; onOpen: (p: string) => void; onOpenBeside: (p: string) => void; fixes: FixGroup[]; next: Line[] };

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

function Board({ t, today, loaded, onOpen, onOpenBeside, fixes, next }: ViewProps) {
  const [pick, setPick] = useState(0);
  const hero = next.length ? next[pick % next.length].item.path : null;
  const [sorting, setSortingState] = useState(sortingOpen);
  const setSorting = (v: boolean) => setSortingState((sortingOpen = v));
  const nFix = new Set(fixes.flatMap((g) => g.fixes.map((f) => f.item.path))).size;
  const row = { onOpen };
  const lines = (ls: Line[], play = false) => ls.map((l) => <Row key={l.item.path} line={l} play={play} hero={l.item.path === hero} {...row} />);
  // 今日やるは次の一手と同じ順（急ぐものから）。候補でないもの（完了・記録中など）はそのあと
  const order = new Map(next.map((l, k) => [l.item.path, k]));
  const todayLines = [...t.today].sort((a, b) => (order.get(a.item.path) ?? 1e9) - (order.get(b.item.path) ?? 1e9));
  const [left, leftH] = useHeight();
  const [right, rightH] = useHeight();
  const head = HEAD_H;
  // 左の列：今日やると、待っているもの・動いている案件で行数を分ける
  const avail = Math.max(2, Math.floor((leftH - 2 * head - GAP_H) / ROW_H));
  const needT = Math.max(1, todayLines.length);
  const needP = Math.max(1, t.waiting.length, t.projects.length);
  let limP = needP;
  let limT = needT;
  if (needT + needP > avail) {
    limP = Math.min(needP, Math.max(3, Math.floor(avail * 0.35)));
    limT = Math.max(1, avail - limP);
    if (limT > needT) (limP += limT - needT), (limT = needT);
  }
  const common = { loaded };
  return (
    <div class="board">
      <NextUp next={next} onOpen={onOpen} pick={pick} setPick={setPick} />
      <div class="board-main">
        <div class="board-col" ref={left}>
          <Block title="今日やる" n={t.today.length} rules="today" limit={limT} {...common} empty="ありません">
            {lines(todayLines, true)}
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
            <Attention
              lines={t.attention}
              height={rightH}
              loaded={loaded}
              onOpen={onOpen}
              action={nFix > 0 && <button class="fold" onClick={() => setSorting(true)}>棚卸 {nFix}件</button>}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// 行・見出しの高さ（app.css と合わせる）
const ROW_H = 34;
const HEAD_H = 34;
const GAP_H = 18;
const ATTN_PAD = 24;
const ATTN_ROW_H = 30;
const GROUP_H = 26;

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

/** 1件の行。どこでも同じ形：題名・薄い補足・右端の期限など。押すとノートを開く。play なら ▶ で作業を始める */
function Row({ line: l, onOpen, play, hero }: { line: Line; onOpen: (p: string) => void; play?: boolean; hero?: boolean }) {
  const i = l.item;
  return (
    <li class={`row${i.status === "done" ? " done" : ""}${hero ? " hero" : ""}`} title={l.note ? `${i.title}：${l.note}` : i.title}>
      <button class="row-title" onClick={() => onOpen(i.path)}>
        {i.title}
      </button>
      <span class="row-sub">{l.sub}</span>
      <span class={`row-right${l.level ? ` ${l.level}` : ""}`}>{l.right}</span>
      {play && i.status !== "done" && (
        <button class="row-play" title="作業を始める" onClick={() => start(i)}>
          ▶
        </button>
      )}
    </li>
  );
}

/**
 * 先に片づける：理由のまとまりごとに見出しを付けて並べる。枠の高さに入る分だけ出し、残りは「ほか N件」。
 * 押すと枠の中だけでスクロールして全部を見られる。
 */
function Attention({ lines, height, loaded, onOpen, action }: { lines: Line[]; height: number; loaded: boolean; onOpen: (p: string) => void; action?: ComponentChildren }) {
  const [all, setAll] = useState(false);
  const avail = height - HEAD_H - ATTN_PAD;
  // 入る行数を数える（まとまりの見出しの高さも入れる。「ほか N件」の1行を残す）
  let used = 0;
  let fit = 0;
  let prev = "";
  for (const l of lines) {
    const h = ATTN_ROW_H + (l.group !== prev ? GROUP_H : 0);
    if (used + h > avail - (fit + 1 < lines.length ? ATTN_ROW_H : 0)) break;
    used += h;
    fit++;
    prev = l.group ?? "";
  }
  const over = !all && fit < lines.length;
  const shown = over ? lines.slice(0, fit) : lines;
  const body: ComponentChildren[] = [];
  shown.forEach((l, k) => {
    if (k === 0 || shown[k - 1].group !== l.group)
      body.push(
        <li class="group" key={`g:${l.group}`}>
          {l.group}
          <span class="n">{lines.filter((x) => x.group === l.group).length}</span>
        </li>,
      );
    body.push(<Row key={l.item.path} line={l} onOpen={onOpen} />);
  });
  return (
    <section class="block attention">
      <h2 title={RULE_OF.attention.join("\n")}>
        先に片づける
        <span class="n">{lines.length}</span>
        {all && fit < lines.length && (
          <button class="fold" onClick={() => setAll(false)}>
            たたむ
          </button>
        )}
        {action}
      </h2>
      {loaded && lines.length === 0 && <p class="empty">ありません</p>}
      <ul class={`rows${all ? " all" : ""}`} style={all ? { maxHeight: `${Math.max(avail, ATTN_ROW_H)}px` } : undefined}>
        {body}
        {over && (
          <li class="row more">
            <button onClick={() => setAll(true)}>ほか {lines.length - shown.length}件を表示</button>
          </li>
        )}
      </ul>
    </section>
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
