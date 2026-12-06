import { useEffect, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { events } from "../events";
import {
  addEntry,
  addPlan,
  baseTitle,
  fromMin,
  dailyPath,
  hhmm,
  newDaily,
  parseLog,
  parsePlan,
  relatedLink,
  relatedPath,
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

type Props = { onClose: () => void; onOpen: (path: string) => void; activePath: string | null };
/** あとから入れる1件（実績か予定） */
export type Draft = { kind: "actual" | "plan"; start: string; end: string; title: string; meeting: boolean; related: string; progress: string };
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
export function RightSidebar({ onClose, onOpen, activePath }: Props) {
  const [now, setNow] = useState(() => new Date());
  const [offset, setOffset] = useState(0); // 表示する日（今日からの日数）
  const [today, setToday] = useState<FileData | null>(null);
  const [viewed, setViewed] = useState<FileData | null>(null);
  const [view, setViewRaw] = useState<"actual" | "plan">("actual");
  const [draft, setDraft] = useState<Draft | null>(null);
  const setView = (v: "actual" | "plan") => {
    setViewRaw(v);
    setDraft((d) => (d && d.kind !== v ? null : d));
  };
  const [interrupt, setInterrupt] = useState<string | null>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [paused, setPaused] = useState<Paused[]>(loadPaused);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    loadOptions().then(setOptions);
    return () => clearInterval(t);
  }, []);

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
      setEnding(null);
      setNotice(null);
      setPaused((ps) => ps.filter((p) => p.title !== input.title));
    }
  };

  /** 割り込み：記録中の作業を中断にして、新しい作業を始める。中断した作業は「中断中」から再開できる */
  const interruptWith = async (name: string) => {
    if (!current || !name.trim() || busy) return;
    const time = hhmm(new Date());
    const info: Paused = { title: baseTitle(current.title), meeting: current.meeting, related: current.related && current.related !== "なし" ? current.related : null, at: time };
    const ok = await mutate(path, (t) => startEntry(stopEntry(t, time, { pause: true }), time, { title: name, meeting: false, related: null }));
    if (ok) {
      setInterrupt(null);
      setPaused((ps) => [info, ...ps.filter((p) => p.title !== info.title)]);
    }
  };

  /** あとから入れる：実績は作業ログに、予定は「## 予定」に書く（表示している日の Daily） */
  const save = async (d: Draft) => {
    if (!d.title.trim() || toMin(d.end) <= toMin(d.start)) return;
    const rel = d.related ? relatedLink(viewPath, d.related) : null;
    const ok = await mutate(viewPath, (t) =>
      d.kind === "plan" ? addPlan(t, d.start, d.end, d.title) : addEntry(t, { start: d.start, end: d.end, title: d.title, meeting: d.meeting, related: rel, progress: d.progress }),
    );
    if (ok) setDraft(null);
  };
  const blank = (start: number, end?: number): Draft => ({
    kind: view,
    start: fromMin(start),
    end: fromMin(end ?? start + 30),
    title: "",
    meeting: false,
    related: relatable(activePath) ? activePath : "",
    progress: "",
  });
  /** 予定を押したら、同じ時刻と名前で実績に入れる準備をする（会議として） */
  const copyPlan = (p: PlanItem) => (setView("actual"), setDraft({ ...blank(toMin(p.start), p.end ? toMin(p.end) : toMin(p.start) + 30), kind: "actual", title: p.title, meeting: true }));
  /** 実績をダブルクリックしたら、同じ内容をそのブロックのすぐ後ろに入れる準備をする */
  const copyBlock = (b: LogBlock) => {
    const s = b.end ? toMin(b.end) : toMin(b.start);
    const len = b.end ? toMin(b.end) - toMin(b.start) : 30;
    setDraft({ ...blank(s, s + Math.max(5, len)), kind: "actual", title: baseTitle(b.title), meeting: b.meeting, related: relatedPath(b.related, viewPath) ?? "" });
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

  const retimeBlock = (b: LogBlock, s: string, e: string | null) => mutate(viewPath, (t) => retime(t, b, s, e));

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const elapsed = current ? Math.max(0, nowMin - toMin(current.start)) : 0;
  const total = { work: 0, meeting: 0 };
  for (const b of blocks) {
    const end = b.end ? toMin(b.end) : offset === 0 ? nowMin : toMin(b.start);
    total[b.meeting ? "meeting" : "work"] += Math.max(0, end - toMin(b.start));
  }
  const extra = [activePath, draft?.related ?? ""].filter((p, i, a): p is string => relatable(p) && a.indexOf(p) === i && !options.some((o) => o.path === p));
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
        {(current || notice || error) && (
          <section class="rec">
            {current && (
              <div class={`rec-card${current.meeting ? " meeting" : ""}`}>
                <div class="rec-label">{current.meeting ? "● 会議中" : "● 記録中"}</div>
                <div class="rec-title">{current.title}</div>
                <div class="rec-time">
                  {current.start}〜（{duration(elapsed)}）
                </div>
                {ending ? (
                  <form
                    class="rec-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      finish(ending);
                    }}
                  >
                    <input placeholder="進捗" value={ending.progress} onInput={(e) => setEnding({ ...ending, progress: e.currentTarget.value })} autoFocus />
                    <input placeholder="残課題" value={ending.remaining} onInput={(e) => setEnding({ ...ending, remaining: e.currentTarget.value })} />
                    <div class="rec-btns">
                      <button type="button" class="btn" onClick={() => setEnding(null)}>
                        戻る
                      </button>
                      <button type="submit" class="btn pri" disabled={busy}>
                        {ending.pause ? "中断を記録" : "終了を記録"}
                      </button>
                    </div>
                  </form>
                ) : interrupt !== null ? (
                  <form
                    class="rec-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      interruptWith(interrupt);
                    }}
                  >
                    <input placeholder="割り込みの作業名" value={interrupt} onInput={(e) => setInterrupt(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && setInterrupt(null)} autoFocus />
                    <div class="rec-btns">
                      <button type="button" class="btn" onClick={() => setInterrupt(null)}>
                        戻る
                      </button>
                      <button type="submit" class="btn pri" disabled={busy || !interrupt.trim()}>
                        割り込む
                      </button>
                    </div>
                  </form>
                ) : (
                  <div class="rec-btns">
                    <button class="btn" onClick={() => setInterrupt("")}>
                      割り込み
                    </button>
                    <span class="fill" />
                    <button class="btn" onClick={() => setEnding({ pause: true, progress: "", remaining: "" })}>
                      中断
                    </button>
                    <button class="btn pri" onClick={() => setEnding({ pause: false, progress: "", remaining: "" })}>
                      終了
                    </button>
                  </div>
                )}
              </div>
            )}
            {notice && !current && <div class="rec-notice">{notice}</div>}
            {error && <div class="rec-error">{error}</div>}
          </section>
        )}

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
          onPickPlan={copyPlan}
          onCopyBlock={copyBlock}
          onCreate={(m, e) => setDraft(blank(m, e))}
          onRetime={retimeBlock}
          draft={draft && draft.kind === view ? draft : null}
          editor={draft && <DraftForm draft={draft} options={relatedOptions} busy={busy} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />}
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

/** あとから入れる1件の欄（タイムラインの、その時間のすぐ下に重ねて出す） */
function DraftForm({ draft: d, options, busy, onChange, onSave, onCancel }: {
  draft: Draft; options: Option[]; busy: boolean; onChange: (d: Draft) => void; onSave: (d: Draft) => void; onCancel: () => void;
}) {
  const set = (p: Partial<Draft>) => onChange({ ...d, ...p });
  const valid = d.title.trim() && HHMM.test(d.start) && HHMM.test(d.end) && toMin(d.end) > toMin(d.start);
  return (
    <form
      class="draft"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(d);
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      <input class="draft-title" placeholder={d.kind === "plan" ? "予定" : "作業名"} value={d.title} onInput={(e) => set({ title: e.currentTarget.value })} autoFocus />
      <div class="draft-row">
        <TimeInput value={d.start} onChange={(v) => set({ start: v })} />
        <span class="draft-sep">–</span>
        <TimeInput value={d.end} onChange={(v) => set({ end: v })} />
        {d.kind === "actual" && (
          <button type="button" class={`draft-chip${d.meeting ? " on" : ""}`} onClick={() => set({ meeting: !d.meeting })}>
            会議
          </button>
        )}
      </div>
      {d.kind === "actual" && (
        <select class="draft-select" value={d.related} onChange={(e) => set({ related: e.currentTarget.value })}>
          <option value="">関連なし</option>
          {options.map((o) => (
            <option value={o.path} key={o.path}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      <div class="draft-btns">
        <button type="button" class="btn small" onClick={onCancel}>
          やめる
        </button>
        <button type="submit" class="btn small pri" disabled={busy || !valid}>
          入れる
        </button>
      </div>
    </form>
  );
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 時刻の入力（HH:MM）。「930」「9:30」も読み、外れたら HH:MM にそろえる */
function TimeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const m = /^(\d{1,2})[:：]?(\d{2})$/.exec(text.trim());
    const v = m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, "0")}:${m[2]}` : value;
    setText(v);
    if (v !== value) onChange(v);
  };
  return (
    <input
      class="draft-time"
      inputMode="numeric"
      maxLength={5}
      value={text}
      onInput={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}
