import { useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { events } from "../events";
import { addDays, classify, DAYS, md, readItems, RULES, STATUS_LABEL, todayTasks, type HomeFile, type Item, type SectionKey } from "../home";
import { ymd } from "../worklog";

type Props = { onOpen: (path: string) => void; onStart: (item: Item) => void };
/** 重ねて開く一覧：1つの区分か、6区分をまとめて */
type Overlay = { key: SectionKey | "all"; reason?: string } | null;

const SEEN_KEY = "wikidash.home.opened";
const END_OF_DAY = 17; // この時刻を過ぎて初めてホームを見たら、終業の振り返りとして6区分を開く
const WATCH = /^(1_daily|2_projects|3_tasks)\//;

/** 始業時（その日はじめて）と終業時（17時以降はじめて）に、6区分をまとめて開く。 */
function autoOpen(now: Date): Overlay {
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
  return { key: "all", reason: slot === "start" ? "始業" : "終業" };
}

export function Home({ onOpen, onStart }: Props) {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [showRules, setShowRules] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const load = () =>
      api.home(addDays(ymd(new Date()), -DAYS.dailyLookback)).then(
        (r) => (setFiles(r.files), setError(false), setToday(ymd(new Date()))),
        () => setError(true),
      );
    load();
    setOverlay(autoOpen(new Date()));
    const off = events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => WATCH.test(c.path))) {
        clearTimeout(timer);
        timer = window.setTimeout(load, 300);
      }
    });
    const tick = setInterval(() => setToday(ymd(new Date())), 60_000);
    return () => (off(), clearTimeout(timer), clearInterval(tick));
  }, []);

  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOverlay(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  const items = useMemo(() => (files ? readItems(files, today) : []), [files, today]);
  const sections = useMemo(() => classify(items, today), [items, today]);
  const tasks = useMemo(() => todayTasks(items, today), [items, today]);
  const open = (path: string) => (setOverlay(null), onOpen(path));
  const d = new Date();

  return (
    <div class="home">
      <div class="home-top">
        <div class="home-date">
          {d.getMonth() + 1}月{d.getDate()}日（{"日月火水木金土"[d.getDay()]}）
          <button class="link-btn" onClick={() => setOverlay({ key: "all" })}>
            6区分をまとめて開く
          </button>
        </div>
        <div class="counts">
          {sections.map((s) => (
            <button key={s.key} class={`count c-${s.key}${s.entries.length ? "" : " zero"}`} onClick={() => setOverlay({ key: s.key })} title={RULES[s.key].rule}>
              <span class="count-n">{files ? s.entries.length : "…"}</span>
              <span class="count-label">{s.label}</span>
            </button>
          ))}
        </div>
      </div>
      {error && <p class="note-error">タスクと案件を読み込めませんでした</p>}

      <div class="home-grid">
        <section class="card today-tasks">
          <h2>今日のタスク <span class="card-n">{tasks.length}</span></h2>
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
        </section>
        <Frame title="受信箱" step="STEP 2" />
        <Frame title="要対応メッセージ" step="STEP 4" />
        <Frame title="AI の作業" step="STEP 1" />
        <Frame title="今見る資料" step="STEP 4" />
      </div>

      {overlay && (
        <div class="overlay" onClick={(e) => e.target === e.currentTarget && setOverlay(null)}>
          <div class={`sheet${overlay.key === "all" ? " wide" : ""}`}>
            <div class="sheet-head">
              <nav class="sheet-tabs">
                <button class={overlay.key === "all" ? "on" : ""} onClick={() => setOverlay({ key: "all" })}>
                  まとめて
                </button>
                {sections.map((s) => (
                  <button key={s.key} class={overlay.key === s.key ? "on" : ""} onClick={() => setOverlay({ key: s.key })}>
                    {s.label} {s.entries.length}
                  </button>
                ))}
              </nav>
              {overlay.reason && <span class="sheet-reason">{overlay.reason}の確認</span>}
              <button class={`rules-btn${showRules ? " on" : ""}`} onClick={() => setShowRules((v) => !v)}>
                判定の条件
              </button>
              <button class="icon-btn" title="閉じる（Esc）" onClick={() => setOverlay(null)}>
                ×
              </button>
            </div>
            <div class={`sheet-body${overlay.key === "all" ? " grid" : ""}`}>
              {sections
                .filter((s) => overlay.key === "all" || overlay.key === s.key)
                .map((s) => (
                  <section key={s.key} class={`sec c-${s.key}`}>
                    <h3>
                      {s.label} <span class="card-n">{s.entries.length}</span>
                    </h3>
                    {showRules && <p class="rule">{RULES[s.key].rule}</p>}
                    {s.entries.length === 0 && <p class="empty">なし</p>}
                    <ul>
                      {s.entries.map((e) => (
                        <li key={e.item.path}>
                          <button class="sec-title" onClick={() => open(e.item.path)}>
                            <span class="kind">{e.item.kind === "task" ? "タスク" : "案件"}</span>
                            {e.item.title}
                          </button>
                          <span class={`sec-note${e.level ? ` ${e.level}` : ""}`}>{e.note}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
            </div>
          </div>
        </div>
      )}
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
