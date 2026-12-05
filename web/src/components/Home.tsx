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
              <ul class="task-list">
                {tasks.map((t) => (
                  <li key={t.path} class={`task st-${t.status ?? "none"}`}>
                    <span class={`chip st-${t.status ?? "none"}`}>{t.status ? STATUS_LABEL[t.status] : t.statusRaw || "未記入"}</span>
                    <button class="task-title" onClick={() => onOpen(t.path)}>
                      {t.title}
                    </button>
                    <span class="task-meta">
                      {t.due && <span class={t.due <= today ? "warn" : ""}>期限 {md(t.due)}</span>}
                      {t.loggedToday && <span class="ok">今日 記録あり</span>}
                    </span>
                    {t.status !== "done" && t.status !== "dropped" && (
                      <button class="task-start" title="右の「今日の時間」に入れて記録を始める準備をする" onClick={() => onStart(t)}>
                        ▶
                      </button>
                    )}
                  </li>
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
 * 6区分をまとめて見る画面。区分の役割ごとに見せ方を変える。
 * 上段：今やること（行動、いちばん大きく）と、気にかけること（停滞・要確認の警告）
 * 下段：期限（日付）・他者待ち（相手）・動いている案件（進み具合）
 * 0件の区分は1行に縮める。
 */
function Board({ sections, ...p }: ViewProps & { sections: Section[] }) {
  const by = Object.fromEntries(sections.map((s) => [s.key, s])) as Record<SectionKey, Section>;
  const alerts = [by.check, by.stalled];
  const alertCount = by.check.entries.length + by.stalled.entries.length;
  return (
    <div class="board">
      <div class="board-top">
        <SectionView section={by.now} {...p} />
        <div class={`attention${alertCount ? "" : " calm"}`}>
          <h3 class="attention-head">{alertCount ? `気にかけること ${alertCount}` : "気にかけることはありません"}</h3>
          {alerts.map((s) => (
            <SectionView key={s.key} section={s} {...p} />
          ))}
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
    <section class={`sec c-${s.key}${empty ? " empty-sec" : ""}`}>
      {bare ? (
        empty && <p class="empty">該当するものはありません</p>
      ) : (
        <h3>
          {s.label} <span class="card-n">{s.entries.length}</span>
          {empty && <span class="none">なし</span>}
        </h3>
      )}
      {showRules && <p class="rule">{RULES[s.key].rule}</p>}
      {!empty && (
        <ul class={`rows r-${s.key}`}>
          {s.entries.map((e) => (
            <li key={e.item.path}>
              <Row k={s.key} e={e} today={today} onOpen={onOpen} onStart={onStart} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Title({ e, onOpen }: { e: Entry; onOpen: (p: string) => void }) {
  return (
    <button class="sec-title" onClick={() => onOpen(e.item.path)}>
      {e.item.kind === "project" && <span class="proj-mark">案件</span>}
      {e.item.title}
    </button>
  );
}

function Row({ k, e, today, onOpen, onStart }: { k: SectionKey; e: Entry; today: string; onOpen: (p: string) => void; onStart: (i: Item) => void }) {
  const i = e.item;
  switch (k) {
    case "now": // 行動：状態と期限、すぐ始められるボタン
      return (
        <div class="row-now">
          <span class={`chip st-${i.status}`}>{i.status ? STATUS_LABEL[i.status] : ""}</span>
          <Title e={e} onOpen={onOpen} />
          {i.due && <span class={`due-pill${i.due <= today ? " over" : ""}`}>期限 {md(i.due)}（{weekday(i.due)}）</span>}
          <button class="task-start" title="右の「今日の時間」に入れる" onClick={() => onStart(i)}>
            ▶
          </button>
        </div>
      );
    case "due": // 日付：左に日付、右に残り日数
      return (
        <div class="row-due">
          <span class={`date-box${(e.days ?? 1) <= 0 ? " over" : ""}`}>
            <b>{md(i.due!)}</b>
            <small>{weekday(i.due!)}</small>
          </span>
          <Title e={e} onOpen={onOpen} />
          <span class={`left${(e.days ?? 1) <= 0 ? " over" : ""}`}>{e.days! < 0 ? `${-e.days!}日過ぎ` : e.days === 0 ? "今日" : `あと${e.days}日`}</span>
        </div>
      );
    case "waiting": // 相手：誰を待っているかを先に
      return (
        <div class="row-wait">
          <span class="who">{i.waitingFor || "相手が未記入"}</span>
          <Title e={e} onOpen={onOpen} />
          <span class="since">{i.followUp ? `確認日 ${md(i.followUp)}` : `動きなし ${e.days}日`}</span>
        </div>
      );
    case "projects": {
      // 進み具合：完了したタスクの割合と次の期限
      const pg = e.progress!;
      return (
        <div class="row-proj">
          <Title e={e} onOpen={onOpen} />
          <span class="bar" title={`${pg.done}/${pg.total} 件完了`}>
            <span style={{ width: `${pg.total ? (pg.done / pg.total) * 100 : 0}%` }} />
          </span>
          <span class="proj-meta">
            {pg.done}/{pg.total} 完了{pg.next ? ` · 次の期限 ${md(pg.next)}` : ""}
          </span>
        </div>
      );
    }
    default: // 停滞・要確認：警告として理由を目立たせる
      return (
        <div class="row-alert">
          <span class="alert-icon">{k === "stalled" ? "⏸" : "!"}</span>
          <div>
            <Title e={e} onOpen={onOpen} />
            <div class="reason">{e.note}</div>
          </div>
        </div>
      );
  }
}
