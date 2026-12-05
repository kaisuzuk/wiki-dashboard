import { useEffect, useRef, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { events } from "../events";
import {
  baseTitle,
  dailyPath,
  hhmm,
  newDaily,
  parseLog,
  parsePlan,
  relatedLink,
  retime,
  running,
  startEntry,
  stopEntry,
  toMin,
  ymd,
  type LogBlock,
  type PlanItem,
  type StartInput,
} from "../worklog";
import { OutlookPanel } from "./OutlookPanel";
import { Timeline } from "./Timeline";

type Prefill = { title: string; related: string; at: number };
type Props = { onClose: () => void; onOpen: (path: string) => void; activePath: string | null; prefill?: Prefill | null };
type Paused = StartInput & { at: string };
type Ending = { pause: boolean; progress: string; remaining: string };
type Option = { path: string; label: string };

const PAUSED_KEY = "wikidash.paused";
const TEMPLATE = "_templates/daily.md";
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

function loadPaused(): Paused[] {
  try {
    const v = JSON.parse(localStorage.getItem(PAUSED_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 関連に選べるノート（Daily 以外の Markdown） */
const relatable = (p: string | null): p is string => !!p && p.toLowerCase().endsWith(".md") && !p.startsWith("1_daily/");

export const label = (p: string) => {
  const parts = p.split("/");
  const f = parts[parts.length - 1];
  return f.toLowerCase() === "readme.md" && parts.length > 1 ? parts[parts.length - 2] : f.replace(/\.md$/i, "");
};

/** 関連の選択肢：タスクと案件 */
export async function loadOptions(): Promise<Option[]> {
  const [tasks, projects] = await Promise.all([api.tree("3_tasks").catch(() => null), api.tree("2_projects").catch(() => null)]);
  const out: Option[] = [];
  for (const e of tasks?.entries ?? []) if (e.kind === "file" && relatable(e.path)) out.push({ path: e.path, label: `タスク：${label(e.path)}` });
  for (const e of projects?.entries ?? []) if (e.kind === "dir") out.push({ path: `${e.path}/README.md`, label: `案件：${e.name}` });
  return out;
}

const duration = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`);

/** 今日の時間：作業記録の開始・終了・中断（F-38）と、予定・実績のタイムライン（F-39）。 */
export function RightSidebar({ onClose, onOpen, activePath, prefill }: Props) {
  const [now, setNow] = useState(() => new Date());
  const [offset, setOffset] = useState(0); // 表示する日（今日からの日数）
  const [today, setToday] = useState<FileData | null>(null);
  const [viewed, setViewed] = useState<FileData | null>(null);
  const [view, setView] = useState<"actual" | "plan">("actual");
  const [title, setTitle] = useState("");
  const [meeting, setMeeting] = useState(false);
  const [related, setRelated] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [paused, setPaused] = useState<Paused[]>(loadPaused);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [next, setNext] = useState<PlanItem | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    loadOptions().then(setOptions);
    return () => clearInterval(t);
  }, []);

  // 開いているノートがタスクか案件なら、関連の初期値にする
  useEffect(() => {
    if (relatable(activePath)) setRelated(activePath);
  }, [activePath]);

  // ホームのタスクの ▶ から来たら、作業名と関連を入れて開始を待つ
  useEffect(() => {
    if (!prefill) return;
    setTitle(prefill.title);
    setMeeting(false);
    setRelated(prefill.related);
    setTimeout(() => titleRef.current?.focus(), 0);
  }, [prefill?.at]);

  const path = dailyPath(now);
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const viewPath = dailyPath(day);

  const load = () => {
    api.readOrNull(path).then((f) => (setToday(f), setLoaded(true)), () => setError("Daily を読み込めませんでした"));
    if (viewPath !== path) api.readOrNull(viewPath).then(setViewed, () => setViewed(null));
  };

  useEffect(() => {
    setLoaded(false);
    load();
    return events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === path || c.path === viewPath)) load();
    });
  }, [path, viewPath]);

  useEffect(() => {
    try {
      localStorage.setItem(PAUSED_KEY, JSON.stringify(paused));
    } catch {
      /* 覚えられない環境では今の画面だけ */
    }
  }, [paused]);

  /** 最新の Daily に変更をかけて保存する。ほかで変わっていたら読み直してかけ直す。 */
  const mutate = async (target: string, change: (text: string) => string) => {
    setBusy(true);
    setError(null);
    try {
      for (let i = 0; i < 3; i++) {
        let cur = await api.readOrNull(target);
        const base = cur?.hash ?? null;
        if (!cur) {
          const tpl = await api.readOrNull(TEMPLATE).catch(() => null);
          cur = { path: target, text: newDaily(tpl?.text ?? null, ymd(new Date())), hash: "", mtime: 0 };
        }
        const text = change(cur.text);
        try {
          const r = await api.write(target, text, base);
          const f = { path: target, text, hash: r.hash, mtime: r.mtime };
          if (target === path) setToday(f);
          else setViewed(f);
          return true;
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
        }
      }
      throw new Error("conflict");
    } catch {
      setError("Daily に書き込めませんでした。もう一度試してください");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const current = today ? running(today.text) : null;
  const shown = viewPath === path ? today : viewed;
  const blocks = shown ? parseLog(shown.text) : [];
  const plan = shown ? parsePlan(shown.text) : [];

  const start = async (input: StartInput) => {
    if (!input.title.trim() || busy) return;
    const ok = await mutate(path, (t) => startEntry(t, hhmm(new Date()), input));
    if (ok) {
      setTitle("");
      setMeeting(false);
      setEnding(null);
      setNext(null);
      setNotice(null);
      setPaused((ps) => ps.filter((p) => p.title !== input.title));
    }
  };

  const finish = async (e: Ending) => {
    if (!current) return;
    const end = hhmm(new Date());
    const info: Paused = { title: baseTitle(current.title), meeting: current.meeting, related: current.related && current.related !== "なし" ? current.related : null, at: end };
    if (await mutate(path, (t) => stopEntry(t, end, { progress: e.progress, remaining: e.remaining, pause: e.pause }))) {
      setEnding(null);
      setNotice(`${current.start}〜${end} ${current.title}${e.pause ? "（中断）" : ""} を記録しました`);
      if (e.pause) setPaused((ps) => [info, ...ps.filter((p) => p.title !== info.title)]);
    }
  };

  /** 予定を押したら、その予定の名前で記録を始める準備をする（会議として）。 */
  const pickPlan = (p: PlanItem) => {
    if (current) return setNext(p);
    setTitle(p.title);
    setMeeting(true);
    setTimeout(() => titleRef.current?.focus(), 0);
  };

  const retimeBlock = (b: LogBlock, s: string, e: string | null) => mutate(viewPath, (t) => retime(t, b, s, e));

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const elapsed = current ? Math.max(0, nowMin - toMin(current.start)) : 0;
  const total = { work: 0, meeting: 0 };
  for (const b of blocks) {
    const end = b.end ? toMin(b.end) : offset === 0 ? nowMin : toMin(b.start);
    total[b.meeting ? "meeting" : "work"] += Math.max(0, end - toMin(b.start));
  }
  const extra = [activePath, related].filter((p, i, a): p is string => relatable(p) && a.indexOf(p) === i && !options.some((o) => o.path === p));
  const relatedOptions = [...extra.map((p) => ({ path: p, label: label(p) })), ...options];

  return (
    <aside class="right">
      <div class="right-head">
        <span class="pane-title">今日の時間</span>
        <span class="fill" />
        <button class="icon-btn" title="閉じる" onClick={onClose}>
          ×
        </button>
      </div>
      <div class="right-body">
        <section class="rec">
          {current ? (
            <div class={`rec-card${current.meeting ? " meeting" : ""}`}>
              <div class="rec-label">{current.meeting ? "● 会議中" : "● 記録中"}</div>
              <div class="rec-title">{current.title}</div>
              <div class="rec-time">
                {current.start}〜（{duration(elapsed)}）
              </div>
              {next && !ending && (
                <div class="rec-next">
                  <span>予定「{next.title}」を始めますか？</span>
                  <div class="rec-btns">
                    <button class="btn small" onClick={() => setNext(null)}>
                      やめる
                    </button>
                    <button class="btn small pri" disabled={busy} onClick={() => start({ title: next.title, meeting: true, related: null })} title="記録中の作業はこの時刻で終えます">
                      今の作業を終えて開始
                    </button>
                  </div>
                </div>
              )}
              {ending ? (
                <form
                  class="rec-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    finish(ending);
                  }}
                >
                  <input placeholder="進捗（空なら未記入のまま）" value={ending.progress} onInput={(e) => setEnding({ ...ending, progress: e.currentTarget.value })} autoFocus />
                  <input placeholder="残課題（空なら未記入のまま）" value={ending.remaining} onInput={(e) => setEnding({ ...ending, remaining: e.currentTarget.value })} />
                  <div class="rec-btns">
                    <button type="button" class="btn" onClick={() => setEnding(null)}>
                      戻る
                    </button>
                    <button type="submit" class="btn pri" disabled={busy}>
                      {ending.pause ? "中断を記録" : "終了を記録"}
                    </button>
                  </div>
                </form>
              ) : (
                <div class="rec-btns">
                  <button class="btn" onClick={() => setEnding({ pause: true, progress: "", remaining: "" })}>
                    中断
                  </button>
                  <button class="btn pri" onClick={() => setEnding({ pause: false, progress: "", remaining: "" })}>
                    終了
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form
              class="rec-form"
              onSubmit={(e) => {
                e.preventDefault();
                start({ title, meeting, related: related ? relatedLink(path, related) : null });
              }}
            >
              <input ref={titleRef} placeholder="作業名" value={title} onInput={(e) => setTitle(e.currentTarget.value)} />
              <div class="rec-row2">
                <div class="seg" role="radiogroup" aria-label="種別">
                  {(["作業", "会議"] as const).map((k) => (
                    <button type="button" role="radio" aria-checked={meeting === (k === "会議")} class={`seg-btn${meeting === (k === "会議") ? " on" : ""}`} onClick={() => setMeeting(k === "会議")} key={k}>
                      {k}
                    </button>
                  ))}
                </div>
                <select class="rec-select" aria-label="関連" value={related} onChange={(e) => setRelated(e.currentTarget.value)}>
                  <option value="">関連: なし</option>
                  {relatedOptions.map((o) => (
                    <option value={o.path} key={o.path}>
                      関連: {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" class="btn pri start-btn" disabled={busy || !title.trim()}>
                ▶ 開始
              </button>
            </form>
          )}
          {notice && !current && <div class="rec-notice">{notice}</div>}
          {error && <div class="rec-error">{error}</div>}
        </section>

        <OutlookPanel plan={today ? parsePlan(today.text) : []} now={now} />

        {paused.length > 0 && (
          <section class="rec-section">
            <div class="rec-head">中断中</div>
            {paused.map((p) => (
              <div class="rec-row" key={p.title}>
                <span class="rec-row-title" title={p.title}>
                  {p.meeting ? "会議 " : ""}
                  {p.title}
                </span>
                <span class="rec-row-time">{p.at}</span>
                <button class="btn small" disabled={busy} onClick={() => start(p)} title={current ? "記録中の作業を終えて再開する" : "再開する"}>
                  再開
                </button>
                <button class="icon-btn" title="一覧から外す" onClick={() => setPaused((ps) => ps.filter((x) => x.title !== p.title))}>
                  ×
                </button>
              </div>
            ))}
          </section>
        )}

        <div class="day-nav">
          <button class="icon-btn" title="前の日" onClick={() => setOffset((o) => o - 1)}>
            ‹
          </button>
          <button class="day-label" title="今日に戻る" onClick={() => setOffset(0)}>
            {day.getMonth() + 1}/{day.getDate()}（{WEEK[day.getDay()]}）{offset === 0 && <span class="day-today">今日</span>}
          </button>
          <button class="icon-btn" title="次の日" onClick={() => setOffset((o) => o + 1)}>
            ›
          </button>
        </div>
        <div class="seg view-seg">
          <button class={`seg-btn${view === "actual" ? " on" : ""}`} onClick={() => setView("actual")}>
            実績
          </button>
          <button class={`seg-btn${view === "plan" ? " on" : ""}`} onClick={() => setView("plan")}>
            予定
          </button>
        </div>

        <Timeline
          view={view}
          plan={plan}
          blocks={blocks}
          now={now}
          isToday={offset === 0}
          busy={busy}
          ready={loaded}
          onPickPlan={pickPlan}
          onRetime={retimeBlock}
          onOpenDaily={() => shown && onOpen(viewPath)}
        />

        <div class="sched-foot">
          <div class="sched-total">
            <span class="dot work" />
            作業 {duration(total.work)}
            <span class="dot meeting" />
            会議 {duration(total.meeting)}
          </div>
          <button class="link-btn" onClick={() => shown && onOpen(viewPath)} disabled={!shown}>
            この日の Daily を開く
          </button>
        </div>
      </div>
    </aside>
  );
}
