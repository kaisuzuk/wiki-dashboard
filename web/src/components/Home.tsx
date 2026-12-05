import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { events } from "../events";
import { addDays, classify, DAYS, md, readItems, RULES, STATUS_LABEL, todayTasks, type Entry, type HomeFile, type Item, type Section, type SectionKey } from "../home";
import { ymd } from "../worklog";

type Props = { onOpen: (path: string) => void; onStart: (item: Item) => void };
/** ホームのタブ：今日のタスク、6区分のまとめ、各区分 */
type Tab = "today" | "all" | SectionKey;

const SEEN_KEY = "wikidash.home.opened";
const END_OF_DAY = 17; // この時刻を過ぎて初めてホームを見たら、終業の振り返りとして6区分を開く
const WATCH = /^(1_daily|2_projects|3_tasks)\//;

/** 始業時（その日はじめて）と終業時（17時以降はじめて）は、6区分のまとめのタブを選んでおく。 */
function autoOpen(now: Date): { tab: Tab } | null {
  const today = ymd(now);
  const slot = now.getHours() >= END_OF_DAY ? "end" : "start";
  let seen: Record<string, string> = {};
  try {
    seen = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    /* 初回 */
  }
  if (seen[slot] === today) return null;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen, start: today, [slot]: today }));
  } catch {
    return null; // 覚えられない環境では毎回開かない
  }
  return { tab: "all" };
}

export function Home({ onOpen, onStart }: Props) {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));
  const [auto] = useState(() => autoOpen(new Date()));
  const [tab, setTab] = useState<Tab>(auto?.tab ?? "today");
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

  const items = useMemo(() => (files ? readItems(files, today) : []), [files, today]);
  const sections = useMemo(() => classify(items, today), [items, today]);
  const tasks = useMemo(() => todayTasks(items, today), [items, today]);
  const d = new Date();

  const tabs: { key: Tab; label: string; n: number | null }[] = [
    { key: "today", label: "今日のタスク", n: tasks.length },
    { key: "all", label: "6区分まとめ", n: null },
    ...sections.map((s) => ({ key: s.key as Tab, label: s.label, n: s.entries.length })),
  ];
  const view = { today, showRules, onOpen, onStart };

  return (
    <div class="home">
      <div class="home-date">
        {d.getMonth() + 1}月{d.getDate()}日（{"日月火水木金土"[d.getDay()]}）
      </div>
      {error && <p class="note-error">タスクと案件を読み込めませんでした</p>}

      <div class="panel">
        <nav class="home-tabs" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              class={`htab c-${t.key}${tab === t.key ? " on" : ""}${t.n === 0 ? " zero" : ""}`}
              onClick={() => setTab(t.key)}
              title={t.key in RULES ? RULES[t.key as SectionKey].rule : undefined}
            >
              {t.n !== null && <span class="htab-n">{files ? t.n : "…"}</span>}
              <span class="htab-label">{t.label}</span>
            </button>
          ))}
        </nav>
        <div class="panel-body">
          {tab !== "today" && (
            <div class="panel-tools">
              <button class={`rules-btn${showRules ? " on" : ""}`} onClick={() => setShowRules((v) => !v)}>
                判定の条件
              </button>
            </div>
          )}
          {tab === "today" ? (
            <>
              {files && tasks.length === 0 && <p class="empty">今日のタスクはありません。予定日を今日にするか、状態を doing にすると出ます。</p>}
              <ul class="rows">
                {tasks.map((t) => (
                  <Row
                    key={t.path}
                    item={t}
                    note={[t.due ? `期限 ${md(t.due)}（${weekday(t.due)}）` : "", t.loggedToday ? "今日 記録あり" : ""].filter(Boolean).join(" · ")}
                    warn={!!t.due && t.due <= today}
                    onOpen={onOpen}
                    onStart={onStart}
                  />
                ))}
              </ul>
            </>
          ) : tab === "all" ? (
            <Board sections={sections} {...view} />
          ) : (
            <SectionView section={sections.find((x) => x.key === tab)!} bare {...view} />
          )}
        </div>
      </div>

      <div class="home-grid">
        <Frame title="受信箱" step="STEP 2" />
        <Frame title="要対応メッセージ" step="STEP 4" />
        <Frame title="AI の作業" step="STEP 1" />
        <Frame title="今見る資料" step="STEP 4" />
      </div>
    </div>
  );
}

function Frame({ title, step }: { title: string; step: string }) {
  return (
    <section class="card frame">
      <h2>{title}</h2>
      <p class="empty">{step} で中身を入れます</p>
    </section>
  );
}

type ViewProps = { today: string; showRules: boolean; onOpen: (path: string) => void; onStart: (item: Item) => void };
const WEEKDAY = "日月火水木金土";
const weekday = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return WEEKDAY[new Date(y, m - 1, dd).getDay()];
};

/**
 * 6区分をまとめて見る画面。行の形はどの区分も同じ（Row）で、区分の違いは見出しの色と補足の文だけ。
 * 上段：今やること と 気にかけること（要確認・停滞）。下段：期限・他者待ち・動いている案件。
 */
function Board({ sections, ...p }: ViewProps & { sections: Section[] }) {
  const by = Object.fromEntries(sections.map((s) => [s.key, s])) as Record<SectionKey, Section>;
  return (
    <div class="board">
      <div class="board-top">
        <SectionView section={by.now} {...p} />
        <div class="board-col">
          <SectionView section={by.check} {...p} />
          <SectionView section={by.stalled} {...p} />
        </div>
      </div>
      <div class="board-bottom">
        <SectionView section={by.due} {...p} />
        <SectionView section={by.waiting} {...p} />
        <SectionView section={by.projects} {...p} />
      </div>
    </div>
  );
}

function SectionView({ section: s, bare, today, showRules, onOpen, onStart }: ViewProps & { section: Section; bare?: boolean }) {
  const empty = s.entries.length === 0;
  return (
    <section class={`sec c-${s.key}`}>
      {!bare && (
        <h3>
          {s.label} <span class="card-n">{s.entries.length}</span>
        </h3>
      )}
      {showRules && <p class="rule">{RULES[s.key].rule}</p>}
      {empty && <p class="empty">なし</p>}
      <ul class="rows">
        {s.entries.map((e) => (
          <Row key={e.item.path} item={e.item} note={note(s.key, e)} warn={warnOf(s.key, e)} onOpen={onOpen} onStart={onStart} />
        ))}
      </ul>
    </section>
  );
}

/** 区分ごとの補足の文 */
function note(k: SectionKey, e: Entry): string {
  const i = e.item;
  const due = i.due ? `期限 ${md(i.due)}（${weekday(i.due)}）` : "";
  switch (k) {
    case "now":
      return [i.status === "doing" ? "" : "予定日が今日", due].filter(Boolean).join(" · ");
    case "due":
      return `${due} · ${e.days! < 0 ? `${-e.days!}日過ぎ` : e.days === 0 ? "今日まで" : `あと${e.days}日`}`;
    case "waiting":
      return `${i.waitingFor || "待ちの相手が未記入"} · ${i.followUp ? `確認日 ${md(i.followUp)}` : `動きなし ${e.days}日`}`;
    case "projects": {
      const pg = e.progress!;
      return `${pg.done}/${pg.total} 完了${pg.next ? ` · 次の期限 ${md(pg.next)}` : ""}`;
    }
    default:
      return e.note;
  }
}

const warnOf = (k: SectionKey, e: Entry) => k === "check" || k === "stalled" || (k === "due" && (e.days ?? 1) <= 0);

/** 1件の行。どの区分・タブでも同じ形：状態 ・ 題名 ・ ▶ / 補足 */
function Row({ item: i, note, warn, onOpen, onStart }: { item: Item; note: string; warn?: boolean; onOpen: (p: string) => void; onStart: (i: Item) => void }) {
  const label = i.kind === "project" ? "案件" : i.status ? STATUS_LABEL[i.status] : i.statusRaw || "未記入";
  const startable = i.kind === "task" && i.status !== "done" && i.status !== "dropped";
  return (
    <li class="row">
      <span class={`chip ${i.kind === "project" ? "proj" : `st-${i.status ?? "none"}`}`}>{label}</span>
      <div class="row-main">
        <button class="row-title" onClick={() => onOpen(i.path)}>
          {i.title}
        </button>
        {note && <div class={`row-note${warn ? " warn" : ""}`}>{note}</div>}
      </div>
      {startable && (
        <button class="task-start" title="右の「今日の時間」に入れる" onClick={() => onStart(i)}>
          ▶
        </button>
      )}
    </li>
  );
}
