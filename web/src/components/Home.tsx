import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "../api";
import { events } from "../events";
import { addDays, DAYS, daysBetween, md, readItems, RULES, triage, type Entry, type HomeFile, type Item, type Line, type Triage } from "../home";
import { ymd } from "../worklog";

type Props = { onOpen: (path: string) => void; onStart: (item: Item) => void };

const WATCH = /^(1_daily|2_projects|3_tasks)\//;
const WEEKDAY = "日月火水木金土";
const dow = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, dd).getDay()];
};

export function Home({ onOpen, onStart }: Props) {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));
  const [showRules, setShowRules] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const load = () =>
      api.home(addDays(ymd(new Date()), -DAYS.dailyLookback)).then(
        (r) => (setFiles(r.files), setError(false), setToday(ymd(new Date()))),
        () => setError(true),
      );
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

  const t = useMemo(() => triage(files ? readItems(files, today) : [], today), [files, today]);
  const [, m, d] = today.split("-").map(Number);
  const p = { t, today, loaded: !!files, showRules, onOpen, onStart };

  return (
    <div class="home">
      <header class="home-head">
        <h1 class="home-date">
          {m}月{d}日<span class="home-dow">（{dow(today)}）</span>
        </h1>
        <p class="home-summary">{files ? summary(t) : "読み込み中…"}</p>
        <span class="home-later" title="受信箱（STEP 2）、要対応メッセージ（STEP 4）、AI の作業（STEP 1）、今見る資料（STEP 4）">あとで入る欄 4</span>
        <button class={`rules-btn${showRules ? " on" : ""}`} onClick={() => setShowRules((v) => !v)}>
          判定の条件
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

type ViewProps = { t: Triage; today: string; loaded: boolean; showRules: boolean; onOpen: (p: string) => void; onStart: (i: Item) => void };

const RULE_OF = {
  attention: [RULES.due.rule.replace(/のうち.*$/, "のうち、期限を過ぎたもの"), RULES.check.rule, RULES.stalled.rule],
  today: ["今やること（" + RULES.now.rule + "）と、今日が期限・今日の作業ログに出てきたタスク"],
  due: [RULES.due.rule],
  waiting: [RULES.waiting.rule + "。確認日が来たものは「先に片づける」へ"],
  projects: [RULES.projects.rule],
} as const;

function Rules({ k, on }: { k: keyof typeof RULE_OF; on: boolean }) {
  if (!on) return null;
  return (
    <ul class="rule">
      {RULE_OF[k].map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

/**
 * 1画面に収まるホーム。上に「この先の7日」の帯、下は左に「今日やる」と「待っているもの・動いている案件」、右に「先に片づける」。
 * 列の高さから各まとまりに出せる行数を決め、入らない分は「ほか N件」にまとめる。押すとそのまとまりの枠の中だけで全部を見られる。
 */
function Board({ t, today, loaded, showRules, onOpen, onStart }: ViewProps) {
  const row = { onOpen, onStart };
  const lines = (ls: Line[]) => ls.map((l) => <Row key={l.item.path} line={l} {...row} />);
  const [left, leftH] = useHeight();
  const [right, rightH] = useHeight();
  const head = HEAD_H + (showRules ? RULE_H : 0);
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
  const common = { showRules, loaded };
  return (
    <div class="board">
      <section class="block week-block">
        <h2>この先の{DAYS.due}日</h2>
        <Rules k="due" on={showRules} />
        <Week due={t.due} today={today} onOpen={onOpen} />
      </section>
      <div class="board-main">
        <div class="board-col" ref={left}>
          <Block title="今日やる" n={t.today.length} rules="today" limit={limT} {...common} empty="今日やるタスクはありません。タスクの予定日を今日にするか、状態を doing にすると出ます。">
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
          <Block cls="attention" title="先に片づける" n={t.attention.length} rules="attention" limit={limA} {...common} empty="先に片づけるものはありません。">
            {lines(t.attention)}
          </Block>
        </div>
      </div>
    </div>
  );
}

// 行・見出しの高さ（app.css と合わせる）
const ROW_H = 34;
const HEAD_H = 30;
const RULE_H = 64;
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
function Block(p: { cls?: string; title: string; n: number; rules: keyof typeof RULE_OF; limit: number; showRules: boolean; loaded: boolean; empty: string; children: ComponentChildren[] }) {
  const [all, setAll] = useState(false);
  const items = p.children;
  const over = !all && items.length > p.limit;
  const shown = over ? items.slice(0, Math.max(0, p.limit - 1)) : items;
  return (
    <section class={`block ${p.cls ?? ""}`}>
      <h2>
        {p.title}
        <span class="n">{p.n}</span>
        {all && items.length > p.limit && (
          <button class="fold" onClick={() => setAll(false)}>
            たたむ
          </button>
        )}
      </h2>
      <Rules k={p.rules} on={p.showRules} />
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

/** 1件の行。どこでも同じ形：題名 ・ 理由や補足 ・ ▶（1行） */
function Row({ line: { item: i, note, warn }, onOpen, onStart }: { line: Line; onOpen: (p: string) => void; onStart: (i: Item) => void }) {
  const startable = i.kind === "task" && i.status !== "done" && i.status !== "dropped";
  return (
    <li class={`row${i.status === "done" ? " done" : ""}`} title={note ? `${i.title}：${note}` : i.title}>
      <button class="row-title" onClick={() => onOpen(i.path)}>
        {i.title}
      </button>
      <span class={`row-note${warn ? " warn" : ""}`}>{note}</span>
      {startable ? (
        <button class="task-start" title="右の「今日の時間」に入れる" aria-label={`${i.title} を開始する`} onClick={() => onStart(i)}>
          ▶
        </button>
      ) : (
        <span class="task-start-space" />
      )}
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

const WEEK_SHOW = 2; // 帯の1日に出す件数。残りは「+N」

/** この先の期限を、今日から DAYS.due 日後までの帯に置く。過ぎたものは左端の「過ぎた」に置く。 */
function Week({ due, today, onOpen }: { due: Entry[]; today: string; onOpen: (p: string) => void }) {
  const days = Array.from({ length: DAYS.due + 1 }, (_, i) => addDays(today, i));
  const late = due.filter((e) => e.item.due! < today);
  const cols: { key: string; head: string; sub: string; items: Entry[]; cls: string }[] = [
    { key: "late", head: "過ぎた", sub: "", items: late, cls: "late" },
    ...days.map((d, i) => {
      const w = dow(d);
      return {
        key: d,
        head: i === 0 ? "今日" : `${Number(d.slice(8))}`,
        sub: w,
        items: due.filter((e) => e.item.due === d),
        cls: `${i === 0 ? "today" : ""}${w === "土" || w === "日" ? " off" : ""}`,
      };
    }),
  ];
  return (
    <div class="week">
      {cols.map((c) => {
        const rest = c.items.slice(WEEK_SHOW);
        return (
          <div key={c.key} class={`week-col ${c.cls}`}>
            <div class="week-head">
              <b>{c.head}</b>
              {c.sub && <span>{c.sub}</span>}
              {c.items.length > 0 && <span class="week-n">{c.items.length}件</span>}
            </div>
            {c.items.slice(0, WEEK_SHOW).map((e) => (
              <button key={e.item.path} class="week-item" title={`${e.item.title}（期限 ${md(e.item.due!)}${c.key === "late" ? `、${daysBetween(e.item.due!, today)}日過ぎ` : ""}）`} onClick={() => onOpen(e.item.path)}>
                {e.item.title}
              </button>
            ))}
            {rest.length > 0 && (
              <span class="week-more" title={rest.map((e) => e.item.title).join("\n")}>
                ほか {rest.length}件
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
