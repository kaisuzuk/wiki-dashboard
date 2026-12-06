import { autoFocus } from "../focus";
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
  INTERRUPT,
  isInterrupt,
  newDaily,
  parseLog,
  parsePlan,
  relatedLink,
  relatedPath,
  removeEntry,
  removePlan,
  retime,
  running,
  startEntry,
  stopEntry,
  toMin,
  ymd,
  type LogBlock,
  type StartInput,
} from "../worklog";
import { useAi } from "../ai";
import { OutlookPanel } from "./OutlookPanel";
import { same, Timeline, type Sel } from "./Timeline";

type Props = { onClose: () => void; onOpen: (path: string) => void; activePath: string | null };
/** あとから入れる1件（実績か予定） */
export type Draft = { kind: "actual" | "plan"; start: string; end: string; title: string; meeting: boolean; related: string; progress: string };
type Paused = StartInput & { at: string; day?: string };
/** 割り込みの間の「戻る先」（メインの作業。1つだけ） */
type Main = StartInput & { at: string; day: string; note: string };
type Interrupting = { memo: string; note: string };
type Ending = { pause: boolean; progress: string; remaining: string };
type Option = { path: string; label: string };
/** コピーした1件（Ctrl+C）。関連はノートのパス */
type Clip = { kind: "actual" | "plan"; start: number; len: number; title: string; meeting: boolean; related: string };
/** 取り消せる変更（Ctrl+Z）：書く前の本文と、書いたあとの hash */
type Undo = { path: string; before: string; hash: string };

const PAUSED_KEY = "wikidash.paused";
const MAIN_KEY = "wikidash.main";
const TEMPLATE = "_templates/daily.md";
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

function loadMain(): Main | null {
  try {
    const v = JSON.parse(localStorage.getItem(MAIN_KEY) ?? "null");
    return v && typeof v.title === "string" ? v : null;
  } catch {
    return null;
  }
}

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

const unfilledText = (v: string) => !v || v === "未記入";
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
  const [interrupt, setInterrupt] = useState<Interrupting | null>(null);
  const [main, setMain] = useState<Main | null>(loadMain);
  const aiItems = useAi();
  const [options, setOptions] = useState<Option[]>([]);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [paused, setPaused] = useState<Paused[]>(loadPaused);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<Sel | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [undos, setUndos] = useState<Undo[]>([]);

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
    setSelected(null);
    setCursor(null);
    setLoaded(false);
    load();
    return events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === path || c.path === viewPath)) load();
    });
  }, [path, viewPath]);

  useEffect(() => {
    try {
      if (main) localStorage.setItem(MAIN_KEY, JSON.stringify(main));
      else localStorage.removeItem(MAIN_KEY);
    } catch {
      /* 覚えられない環境では今の画面だけ */
    }
  }, [main]);

  useEffect(() => {
    try {
      localStorage.setItem(PAUSED_KEY, JSON.stringify(paused));
    } catch {
      /* 覚えられない環境では今の画面だけ */
    }
  }, [paused]);

  /** 最新の Daily に変更をかけて保存する。ほかで変わっていたら読み直してかけ直す。 */
  const mutate = async (target: string, change: (text: string) => string, undoable = false) => {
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
          if (undoable && base) setUndos((u) => [...u.slice(-29), { path: target, before: cur!.text, hash: r.hash }]);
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

  /** 記録中の作業を「中断中」に入れる形で */
  const asPaused = (b: LogBlock, at: string): Paused => ({
    title: baseTitle(b.title), meeting: b.meeting, related: b.related && b.related !== "なし" ? b.related : null, at, day: ymd(new Date()),
  });

  /** 中断中から再開する。記録中の作業があれば中断にして、中断中に入れる */
  const resume = async (input: StartInput) => {
    if (!input.title.trim() || busy) return;
    const time = hhmm(new Date());
    const prev = current && !isInterrupt(current.title) ? asPaused(current, time) : null;
    const ok = await mutate(path, (t) => startEntry(stopEntry(t, time, { pause: !!prev }), time, input));
    if (ok) {
      setEnding(null);
      setNotice(null);
      setPaused((ps) => [...(prev ? [prev] : []), ...ps.filter((p) => p.title !== input.title && p.title !== prev?.title)]);
    }
  };

  /** 割り込み：記録中の作業を中断にして割り込みを始める。メインは「戻る先」に残す（割り込み中の割り込みは入れ子にせず、戻る先はそのまま） */
  const interruptWith = async (it: Interrupting) => {
    if (!current || busy) return;
    const time = hhmm(new Date());
    const memo = it.memo.replace(/\s+/g, " ").trim();
    const title = memo ? `${INTERRUPT}${memo}` : "割り込み";
    const fromMain = !isInterrupt(current.title);
    const note = it.note.trim();
    const ok = await mutate(path, (t) => startEntry(stopEntry(t, time, fromMain ? { pause: true, progress: note || undefined } : {}), time, { title, meeting: false, related: null }));
    if (ok) {
      setInterrupt(null);
      if (fromMain) setMain({ ...asPaused(current, time), day: ymd(new Date()), note: note || (unfilledText(current.progress) ? "" : current.progress) });
    }
  };

  /** 戻る：メインを再開する（割り込みは同じ時刻で終える。割り込みでない作業が記録中なら中断中に入れる） */
  const goBack = async () => {
    if (!main || busy) return;
    const time = hhmm(new Date());
    const prev = current && !isInterrupt(current.title) && baseTitle(current.title) !== main.title ? asPaused(current, time) : null;
    const ok = await mutate(path, (t) => startEntry(stopEntry(t, time, { pause: !!prev }), time, { title: main.title, meeting: main.meeting, related: main.related }));
    if (ok) {
      setMain(null);
      setInterrupt(null);
      setNotice(null);
      if (prev) setPaused((ps) => [prev, ...ps.filter((p) => p.title !== prev.title)]);
      setPaused((ps) => ps.filter((p) => p.title !== main.title));
    }
  };

  /** あとから入れる：実績は作業ログに、予定は「## 予定」に書く（表示している日の Daily） */
  const save = async (d: Draft) => {
    if (!d.title.trim() || toMin(d.end) <= toMin(d.start)) return;
    const rel = d.related ? relatedLink(viewPath, d.related) : null;
    const ok = await mutate(viewPath, (t) =>
      d.kind === "plan" ? addPlan(t, d.start, d.end, d.title) : addEntry(t, { start: d.start, end: d.end, title: d.title, meeting: d.meeting, related: rel, progress: d.progress }),
      true,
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
  /** 1件を、表示している日の実績か予定に入れる（貼り付け・複製のドラッグ）。入れたものを選ぶ */
  const put = async (kind: "actual" | "plan", c: Omit<Clip, "kind">, start: number) => {
    const s = fromMin(start);
    const e = fromMin(Math.min(start + c.len, 24 * 60 - 1));
    if (toMin(e) <= toMin(s)) return;
    const rel = c.related ? relatedLink(viewPath, c.related) : null;
    const ok = await mutate(
      viewPath,
      (t) => (kind === "plan" ? addPlan(t, s, e, c.title) : addEntry(t, { start: s, end: e, title: c.title, meeting: c.meeting, related: rel })),
      true,
    );
    if (ok) {
      setSelected({ kind, start: s, end: e, title: c.title.replace(/\s+/g, " ").trim() });
      setCursor(null);
    }
  };
  const copyDrag = (b: LogBlock, s: string, e: string) =>
    put("actual", { start: toMin(b.start), len: toMin(e) - toMin(s), title: baseTitle(b.title), meeting: b.meeting, related: relatedPath(b.related, viewPath) ?? "" }, toMin(s));

  /** 選んでいるものをコピーする。予定は会議として実績に貼る */
  const copySelected = () => {
    if (!selected) return false;
    const s = toMin(selected.start);
    if (selected.kind === "plan") {
      const p = plan.find((x) => same(selected, "plan", x));
      if (!p) return false;
      setClip({ kind: "plan", start: s, len: p.end ? toMin(p.end) - s : 30, title: p.title, meeting: true, related: "" });
    } else {
      const b = blocks.find((x) => same(selected, "actual", x));
      if (!b) return false;
      const end = b.end ? toMin(b.end) : offset === 0 ? Math.max(nowMin, s + 5) : s + 30;
      setClip({ kind: "actual", start: s, len: end - s, title: baseTitle(b.title), meeting: b.meeting, related: relatedPath(b.related, viewPath) ?? "" });
    }
    return true;
  };
  /** 貼る：空いているところを押した時刻に。押していなければコピーしたものと同じ時刻に */
  const paste = () => {
    if (!clip || busy) return false;
    put(view, clip, cursor ?? clip.start);
    return true;
  };
  const removeSelected = async () => {
    if (!selected || busy) return false;
    const sel = selected;
    if (await mutate(viewPath, (t) => (sel.kind === "plan" ? removePlan(t, sel) : removeEntry(t, sel)), true)) setSelected(null);
    return true;
  };
  /** 取り消す：最後の変更の前の本文に戻す（そのあとほかで変わっていたら戻さない） */
  const undo = async () => {
    const u = undos[undos.length - 1];
    if (!u || busy) return false;
    setUndos((x) => x.slice(0, -1));
    const cur = await api.readOrNull(u.path).catch(() => null);
    if (!cur || cur.hash !== u.hash) {
      setError("ほかで変わったので取り消せませんでした");
      return true;
    }
    await mutate(u.path, () => u.before);
    setSelected(null);
    return true;
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let done = false;
    if (mod && k === "c") done = copySelected();
    else if (mod && k === "v") done = paste();
    else if (mod && k === "z" && !e.shiftKey) {
      undo();
      done = undos.length > 0;
    } else if (!mod && (e.key === "Delete" || e.key === "Backspace")) {
      removeSelected();
      done = !!selected;
    } else if (e.key === "Escape" && (selected || cursor !== null)) {
      setSelected(null);
      setCursor(null);
      done = true;
    }
    if (done) e.preventDefault();
  };

  const finish = async (e: Ending) => {
    if (!current) return;
    const end = hhmm(new Date());
    const info = asPaused(current, end);
    if (await mutate(path, (t) => stopEntry(t, end, { progress: e.progress, remaining: e.remaining, pause: e.pause }))) {
      setEnding(null);
      setNotice(`${current.start}〜${end} ${current.title}${e.pause ? "（中断）" : ""} を記録しました`);
      if (e.pause) setPaused((ps) => [info, ...ps.filter((p) => p.title !== info.title)]);
    }
  };

  const retimeBlock = async (b: LogBlock, s: string, e: string | null) => {
    const ok = await mutate(viewPath, (t) => retime(t, b, s, e), true);
    if (ok && same(selected, "actual", b)) setSelected({ kind: "actual", start: s, end: e, title: b.title });
    return ok;
  };

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const inInterrupt = !!current && isInterrupt(current.title);
  // 戻る先の「離れる直前にやっていたこと」：AI の作業なら AI の今の ToDo か最後の指示、人の作業なら割り込む前のメモ
  const ai = main ? aiItems.find((x) => x.title === main.title && x.session !== "wiki") : undefined;
  const aiLine = ai ? (ai.todos.find((x) => x.status === "in_progress")?.content ?? ai.prompt) : "";
  const backLine = [main?.note, aiLine && `AI：${aiLine}`].filter(Boolean).join("　");
  const elapsed = current ? Math.max(0, nowMin - toMin(current.start)) : 0;
  const total = { work: 0, meeting: 0 };
  for (const b of blocks) {
    const end = b.end ? toMin(b.end) : offset === 0 ? nowMin : toMin(b.start);
    total[b.meeting ? "meeting" : "work"] += Math.max(0, end - toMin(b.start));
  }
  const extra = [activePath, draft?.related ?? ""].filter((p, i, a): p is string => relatable(p) && a.indexOf(p) === i && !options.some((o) => o.path === p));
  const relatedOptions = [...extra.map((p) => ({ path: p, label: label(p) })), ...options];

  return (
    <aside class="right" onKeyDown={onKey}>
      <div class="right-head">
        <span class="pane-title">今日の時間</span>
        <span class="fill" />
        <button class="icon-btn" title="閉じる" onClick={onClose}>
          ×
        </button>
      </div>
      <div class="right-body">
        <StaleRunning today={now} busy={busy} onStop={(target, change) => mutate(target, change)} />
        {(current || main || notice || error) && (
          <section class="rec">
            {current && (
              <div class={`rec-card${current.meeting ? " meeting" : ""}${inInterrupt ? " interrupt" : ""}`}>
                <div class="rec-label">{inInterrupt ? "● 割り込み中" : current.meeting ? "● 会議中" : "● 記録中"}</div>
                <div class="rec-title">{inInterrupt ? current.title.slice(INTERRUPT.length) || "割り込み" : current.title}</div>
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
                    <input placeholder="進捗" value={ending.progress} onInput={(e) => setEnding({ ...ending, progress: e.currentTarget.value })} ref={autoFocus} />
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
                    onKeyDown={(e) => e.key === "Escape" && setInterrupt(null)}
                  >
                    <input placeholder="割り込みの内容" value={interrupt.memo} onInput={(e) => setInterrupt({ ...interrupt, memo: e.currentTarget.value })} ref={autoFocus} />
                    {!inInterrupt && (
                      <input placeholder="今の作業はどこまで" value={interrupt.note} onInput={(e) => setInterrupt({ ...interrupt, note: e.currentTarget.value })} />
                    )}
                    <div class="rec-btns">
                      <button type="button" class="btn" onClick={() => setInterrupt(null)}>
                        やめる
                      </button>
                      <button type="submit" class="btn pri" disabled={busy}>
                        割り込む
                      </button>
                    </div>
                  </form>
                ) : (
                  <div class="rec-btns">
                    <button class="btn" onClick={() => setInterrupt({ memo: "", note: "" })}>
                      割り込み
                    </button>
                    <span class="fill" />
                    {!(inInterrupt && main) && (
                      <button class="btn" onClick={() => setEnding({ pause: true, progress: "", remaining: "" })}>
                        中断
                      </button>
                    )}
                    <button class={`btn${inInterrupt && main ? "" : " pri"}`} onClick={() => setEnding({ pause: false, progress: "", remaining: "" })}>
                      終了
                    </button>
                  </div>
                )}
              </div>
            )}
            {main && (
              <div class="rec-back">
                <div class="rec-back-main">
                  <div class="rec-back-label">戻る先{main.day !== ymd(now) ? `（${main.day.slice(5).replace("-", "/")}）` : ""}</div>
                  <div class="rec-back-title" title={main.title}>
                    {main.title}
                  </div>
                  {backLine && (
                    <div class="rec-back-note" title={backLine}>
                      {backLine}
                    </div>
                  )}
                </div>
                <div class="rec-back-btns">
                  <button class="btn pri" disabled={busy} onClick={goBack}>
                    戻る
                  </button>
                  <button class="icon-btn" title="戻らない" onClick={() => setMain(null)}>
                    ×
                  </button>
                </div>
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
                <span class="rec-row-time">{p.day && p.day !== ymd(now) ? `${p.day.slice(5).replace("-", "/")} ` : ""}{p.at}</span>
                <button class="btn small" disabled={busy} onClick={() => resume(p)}>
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
          selected={selected && selected.kind === view ? selected : null}
          onSelect={(s) => (setSelected(s), setCursor(null), setDraft(null))}
          cursor={cursor}
          onCursor={setCursor}
          onCopyDrag={copyDrag}
          onCreate={(m, e) => (setSelected(null), setCursor(null), setDraft(blank(m, e)))}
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
      <input class="draft-title" placeholder={d.kind === "plan" ? "予定" : "作業名"} value={d.title} onInput={(e) => set({ title: e.currentTarget.value })} ref={autoFocus} />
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

/** 前の日に記録中のまま残った作業（7日前まで）。終わった時刻を入れて終える */
function StaleRunning({ today, busy, onStop }: { today: Date; busy: boolean; onStop: (path: string, change: (t: string) => string) => Promise<boolean> }) {
  const [found, setFound] = useState<{ path: string; day: Date; block: LogBlock } | null>(null);
  const [end, setEnd] = useState("");
  const key = ymd(today);
  const check = async () => {
    for (let i = 1; i <= 7; i++) {
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const f = await api.readOrNull(dailyPath(day)).catch(() => null);
      const b = f && running(f.text);
      if (b) {
        setFound({ path: dailyPath(day), day, block: b });
        setEnd(fromMin(Math.min(toMin(b.start) + 60, 23 * 60 + 59)));
        return;
      }
    }
    setFound(null);
  };
  useEffect(() => {
    check();
  }, [key]);
  if (!found) return null;
  const b = found.block;
  const ok = HHMM.test(end) && toMin(end) > toMin(b.start);
  return (
    <section class="rec">
      <div class="rec-card stale">
        <div class="rec-label">
          ● {found.day.getMonth() + 1}/{found.day.getDate()}（{WEEK[found.day.getDay()]}）から記録中のまま
        </div>
        <div class="rec-title">{b.title}</div>
        <form
          class="rec-btns"
          onSubmit={async (e) => {
            e.preventDefault();
            if (ok && (await onStop(found.path, (t) => stopEntry(t, end)))) check();
          }}
        >
          <span class="rec-time">{b.start}〜</span>
          <TimeInput value={end} onChange={setEnd} />
          <span class="fill" />
          <button type="submit" class="btn pri" disabled={busy || !ok}>
            終える
          </button>
        </form>
      </div>
    </section>
  );
}
