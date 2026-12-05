import { useEffect, useMemo, useState } from "preact/hooks";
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
        <button class={`rules-btn${showRules ? " on" : ""}`} onClick={() => setShowRules((v) => !v)}>
          判定の条件
        </button>
      </header>
      {error && <p class="note-error">タスクと案件を読み込めませんでした</p>}
      <Board {...p} />
      <p class="home-later">
        あとで入る欄：受信箱（STEP 2）、要対応メッセージ（STEP 4）、AI の作業（STEP 1）、今見る資料（STEP 4）
      </p>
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

/** 開いたら全部見える1列：先に片づける・今日やる・この先の7日・待っているもの・動いている案件 */
function Board({ t, today, loaded, showRules, onOpen, onStart }: ViewProps) {
  const row = { onOpen, onStart };
  return (
    <div class="board">
      {(t.attention.length > 0 || !loaded) && (
        <section class="block attention">
          <h2>
            先に片づける<span class="n">{t.attention.length}</span>
          </h2>
          <Rules k="attention" on={showRules} />
          <ul class="rows">
            {t.attention.map((l) => (
              <Row key={l.item.path} line={l} {...row} />
            ))}
          </ul>
        </section>
      )}
      <section class="block">
        <h2>
          今日やる<span class="n">{t.today.length}</span>
        </h2>
        <Rules k="today" on={showRules} />
        {loaded && t.today.length === 0 && <p class="empty">今日やるタスクはありません。タスクの予定日を今日にするか、状態を doing にすると出ます。</p>}
        <ul class="rows big">
          {t.today.map((l) => (
            <Row key={l.item.path} line={l} {...row} />
          ))}
        </ul>
      </section>
      <section class="block">
        <h2>この先の{DAYS.due}日</h2>
        <Rules k="due" on={showRules} />
        <Week due={t.due} today={today} onOpen={onOpen} />
      </section>
      <div class="board-pair">
        <section class="block">
          <h2>
            待っているもの<span class="n">{t.waiting.length}</span>
          </h2>
          <Rules k="waiting" on={showRules} />
          {loaded && t.waiting.length === 0 && <p class="empty">なし</p>}
          <ul class="rows">
            {t.waiting.map((l) => (
              <Row key={l.item.path} line={l} {...row} />
            ))}
          </ul>
        </section>
        <section class="block">
          <h2>
            動いている案件<span class="n">{t.projects.length}</span>
          </h2>
          <Rules k="projects" on={showRules} />
          {loaded && t.projects.length === 0 && <p class="empty">なし</p>}
          <ul class="rows">
            {t.projects.map((e) => (
              <Project key={e.item.path} e={e} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

/* ───── 共通の部品 ───── */

/** 1件の行。どこでも同じ形：題名 / 理由・補足 ・ ▶ */
function Row({ line: { item: i, note, warn }, onOpen, onStart }: { line: Line; onOpen: (p: string) => void; onStart: (i: Item) => void }) {
  const startable = i.kind === "task" && i.status !== "done" && i.status !== "dropped";
  return (
    <li class={`row${i.status === "done" ? " done" : ""}`}>
      <div class="row-main">
        <button class="row-title" onClick={() => onOpen(i.path)}>
          {i.title}
        </button>
        {note && <div class={`row-note${warn ? " warn" : ""}`}>{note}</div>}
      </div>
      {startable && (
        <button class="task-start" title="右の「今日の時間」に入れる" aria-label={`${i.title} を開始する`} onClick={() => onStart(i)}>
          ▶
        </button>
      )}
    </li>
  );
}

function Project({ e, onOpen }: { e: Entry; onOpen: (p: string) => void }) {
  const pg = e.progress!;
  return (
    <li class="row">
      <div class="row-main">
        <button class="row-title" onClick={() => onOpen(e.item.path)}>
          {e.item.title}
        </button>
        <div class="row-note">
          {pg.total - pg.done}件残り{pg.next ? `　次の期限 ${md(pg.next)}（${dow(pg.next)}）` : ""}
        </div>
      </div>
      <span class="meter" title={`${pg.done}/${pg.total} 完了`}>
        <span style={{ width: `${pg.total ? (pg.done / pg.total) * 100 : 0}%` }} />
      </span>
      <span class="meter-n">
        {pg.done}/{pg.total}
      </span>
    </li>
  );
}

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
      {cols.map((c) => (
        <div key={c.key} class={`week-col ${c.cls}`}>
          <div class="week-head">
            <b>{c.head}</b>
            {c.sub && <span>{c.sub}</span>}
          </div>
          {c.items.map((e) => (
            <button key={e.item.path} class="week-item" title={`${e.item.title}（期限 ${md(e.item.due!)}${c.key === "late" ? `、${daysBetween(e.item.due!, today)}日過ぎ` : ""}）`} onClick={() => onOpen(e.item.path)}>
              {e.item.title}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

