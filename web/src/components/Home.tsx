import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { events } from "../events";
import { addDays, DAYS, daysBetween, md, readItems, RULES, triage, type Entry, type HomeFile, type Item, type Line, type SectionKey, type Triage } from "../home";
import { ymd } from "../worklog";

type Props = { onOpen: (path: string) => void; onStart: (item: Item) => void };

const SEEN_KEY = "wikidash.home.opened";
const END_OF_DAY = 17; // この時刻を過ぎて初めてホームを見たら、終業の振り返り
const WATCH = /^(1_daily|2_projects|3_tasks)\//;
const WEEKDAY = "日月火水木金土";
const dow = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, dd).getDay()];
};

/** 始業時（その日はじめて）と終業時（17時以降はじめて）に開いたか */
function firstOpen(now: Date): boolean {
  const today = ymd(now);
  const slot = now.getHours() >= END_OF_DAY ? "end" : "start";
  let seen: Record<string, string> = {};
  try {
    seen = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    /* 初回 */
  }
  if (seen[slot] === today) return false;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen, start: today, [slot]: today }));
  } catch {
    return false;
  }
  return true;
}

const variant = (): "a" | "b" => {
  const q = new URLSearchParams(location.search).get("home");
  return q === "b" ? "b" : "a";
};

export function Home({ onOpen, onStart }: Props) {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));
  const [first] = useState(() => firstOpen(new Date()));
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
      {variant() === "b" ? <HomeB {...p} first={first} /> : <HomeA {...p} />}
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

/* ───── 案A：開いたら全部見える1列。タブなし ───── */
function HomeA({ t, today, loaded, showRules, onOpen, onStart }: ViewProps) {
  const row = { onOpen, onStart };
  return (
    <div class="ha">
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
      <div class="ha-pair">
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

/* ───── 案B：左に縦のタブ（3つのまとまり）、右に1つの一覧。枠の大きさは固定 ───── */
type BTab = "today" | "attention" | "due" | "waiting" | "projects";
function HomeB({ t, today, loaded, showRules, onOpen, onStart, first }: ViewProps & { first: boolean }) {
  const [tab, setTab] = useState<BTab | null>(null);
  const cur: BTab = tab ?? (first && t.attention.length ? "attention" : "today");
  const groups: { head: string; tabs: { key: BTab; label: string; n: number }[] }[] = [
    { head: "今日", tabs: [{ key: "today", label: "今日やる", n: t.today.length }, { key: "attention", label: "先に片づける", n: t.attention.length }] },
    {
      head: "この先",
      tabs: [
        { key: "due", label: `期限（${DAYS.due}日以内）`, n: t.due.length },
        { key: "waiting", label: "待っているもの", n: t.waiting.length },
        { key: "projects", label: "動いている案件", n: t.projects.length },
      ],
    },
  ];
  const row = { onOpen, onStart };
  const dueLines: Line[] = t.due.map((e) => ({
    item: e.item,
    note: e.days! < 0 ? `期限 ${md(e.item.due!)}（${dow(e.item.due!)}）を${-e.days!}日過ぎた` : e.days === 0 ? "今日が期限" : `期限 ${md(e.item.due!)}（${dow(e.item.due!)}）あと${e.days}日`,
    warn: e.days! <= 0,
  }));
  const lines: Record<Exclude<BTab, "projects">, Line[]> = { today: t.today, attention: t.attention, due: dueLines, waiting: t.waiting };
  const label = groups.flatMap((g) => g.tabs).find((x) => x.key === cur)!;
  return (
    <div class="hb">
      <nav class="hb-nav" role="tablist" aria-orientation="vertical">
        {groups.map((g) => (
          <div class="hb-group" key={g.head}>
            <div class="hb-head">{g.head}</div>
            {g.tabs.map((x) => (
              <button key={x.key} role="tab" aria-selected={cur === x.key} class={`hb-tab${cur === x.key ? " on" : ""}${x.key === "attention" && x.n ? " alert" : ""}`} onClick={() => setTab(x.key)}>
                <span>{x.label}</span>
                <span class="n">{loaded ? x.n : "…"}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section class="hb-body" role="tabpanel">
        <h2>{label.label}</h2>
        <Rules k={cur} on={showRules} />
        {loaded && label.n === 0 && <p class="empty">なし</p>}
        <ul class={`rows${cur === "today" ? " big" : ""}`}>
          {cur === "projects" ? t.projects.map((e) => <Project key={e.item.path} e={e} onOpen={onOpen} />) : lines[cur].map((l) => <Row key={l.item.path} line={l} {...row} />)}
        </ul>
        {cur === "due" && <Week due={t.due} today={today} onOpen={onOpen} />}
      </section>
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

export type { SectionKey };
