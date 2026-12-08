import { autoFocus } from "../focus";
import { useEffect, useRef, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { events } from "../events";
import { reveal } from "../search";
import { Tweets } from "./Tweets";
import { TWEET_FOCUS } from "../tweets";
import {
  addEntry,
  addPlan,
  baseTitle,
  blockTarget,
  fromMin,
  dailyPath,
  hhmm,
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
import { setPaused, useWorkState } from "../workState";
import { asPaused, NowCard } from "./NowCard";
import { useHomeData } from "../homeData";
import { startWork } from "../recordWork";
import { RelatedInput } from "./RelatedInput";
import { AiNotices } from "./AiNotices";
import { Meetings, OutlookPanel, useOutlook } from "./OutlookPanel";
import { same, Timeline, type Cursor, type Sel } from "./Timeline";

type Props = { onOpen: (path: string) => void; onOpenAi: (term: string) => void; onHome: () => void; activePath: string | null };
/** あとから入れる1件（実績か予定） */
export type Draft = { kind: "actual" | "plan"; start: string; end: string; title: string; meeting: boolean; related: string; progress: string };
/** コピーした1件（Ctrl+C）。関連はノートのパス */
type Clip = { kind: "actual" | "plan"; start: number; len: number; title: string; meeting: boolean; related: string };
/** 取り消せる変更（Ctrl+Z）：書く前の本文と、書いたあとの hash */
type Undo = { path: string; before: string; hash: string };

const TEMPLATE = "_templates/daily.md";
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

/** 関連に選べるノート（Daily 以外の Markdown） */
const relatable = (p: string | null): p is string => !!p && p.toLowerCase().endsWith(".md") && !p.startsWith("1_daily/");

export const label = (p: string) => {
  const parts = p.split("/");
  const f = parts[parts.length - 1];
  return f.toLowerCase() === "readme.md" && parts.length > 1 ? parts[parts.length - 2] : f.replace(/\.md$/i, "");
};

const duration = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`);

const TAB = "wikidash.rightTab";

/** 右サイドバー：いちばん上に「いまの作業」（F-38）を固定し、その下を「いま」（会議・AI の知らせ・中断中）と「スケジュール」（予定・実績のタイムライン、F-39）のタブで切り替える。 */
export function RightSidebar({ onOpen, onOpenAi, onHome, activePath }: Props) {
  const [tab, setTabRaw] = useState<"now" | "sched">(() => (localStorage.getItem(TAB) === "sched" ? "sched" : "now"));
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const setTab = (t: "now" | "sched") => (localStorage.setItem(TAB, t), setTabRaw(t));
  const [outlook, setOutlook] = useOutlook();
  const [now, setNow] = useState(() => new Date());
  const [offset, setOffset] = useState(0); // 表示する日（今日からの日数）
  const [today, setToday] = useState<FileData | null>(null);
  const [viewed, setViewed] = useState<FileData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const { paused } = useWorkState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<Sel | null>(null);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [undos, setUndos] = useState<Undo[]>([]);

  // Ctrl/⌘+I：「いま」タブに切り替えてつぶやきの欄へ
  useEffect(() => {
    const go = () => {
      if (tabRef.current !== "now") {
        setTab("now");
        setTimeout(() => window.dispatchEvent(new Event(TWEET_FOCUS)), 30);
      }
    };
    window.addEventListener(TWEET_FOCUS, go);
    return () => window.removeEventListener(TWEET_FOCUS, go);
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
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

  /** 中断中から再開する。記録中の作業があれば中断にして、中断中に入れる */
  const resume = async (input: StartInput) => {
    if (!input.title.trim() || busy) return;
    const time = hhmm(new Date());
    const prev = current && !isInterrupt(current.title) ? asPaused(current, time) : null;
    const ok = await mutate(path, (t) => startEntry(stopEntry(t, time, { pause: !!prev }), time, input));
    if (ok) {
      setPaused((ps) => [...(prev ? [prev] : []), ...ps.filter((p) => p.title !== input.title && p.title !== prev?.title)]);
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
  const blank = (kind: Draft["kind"], start: number, end?: number): Draft => ({
    kind,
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
    const title = c.title.replace(/\s+/g, " ").trim();
    // 同じ時間・同じ名前のものがすでにあれば、入れずにそれを選ぶ
    const dup = kind === "plan" ? plan.some((x) => x.start === s && x.end === e && x.title === title) : blocks.some((x) => x.start === s && x.end === e && baseTitle(x.title) === title);
    if (dup) {
      setSelected({ kind, start: s, end: e, title: kind === "plan" ? title : blocks.find((x) => x.start === s && x.end === e && baseTitle(x.title) === title)!.title });
      setCursor(null);
      return;
    }
    const rel = c.related ? relatedLink(viewPath, c.related) : null;
    const ok = await mutate(
      viewPath,
      (t) => (kind === "plan" ? addPlan(t, s, e, c.title) : addEntry(t, { start: s, end: e, title: c.title, meeting: c.meeting, related: rel })),
      true,
    );
    if (ok) {
      setSelected({ kind, start: s, end: e, title });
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
  /** 貼る：空いているところを押した列と時刻に。押していなければコピーしたものと同じ列・同じ時刻に */
  const paste = () => {
    if (!clip || busy) return false;
    put(cursor?.kind ?? clip.kind, clip, cursor?.m ?? clip.start);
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

  const retimeBlock = async (b: LogBlock, s: string, e: string | null) => {
    const ok = await mutate(viewPath, (t) => retime(t, b, s, e), true);
    if (ok && same(selected, "actual", b)) setSelected({ kind: "actual", start: s, end: e, title: b.title });
    return ok;
  };

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const total = { work: 0, meeting: 0 };
  for (const b of blocks) {
    const end = b.end ? toMin(b.end) : offset === 0 ? nowMin : toMin(b.start);
    total[b.meeting ? "meeting" : "work"] += Math.max(0, end - toMin(b.start));
  }

  return (
    <aside class="right" onKeyDown={onKey}>
      <NowCard text={today?.text ?? null} now={now} />
      <nav class="right-tabs">
        <button class={tab === "now" ? "on" : ""} onClick={() => setTab("now")}>
          いま
        </button>
        <button class={tab === "sched" ? "on" : ""} onClick={() => setTab("sched")}>
          スケジュール
        </button>
      </nav>
      {tab === "now" ? (
        <div class="right-body np">
          <NextUpRow onOpen={onOpen} onHome={onHome} />
          <StaleRunning today={now} busy={busy} onStop={(target, change) => mutate(target, change)} />
          <Meetings plan={today ? parsePlan(today.text) : []} now={now} st={outlook} />
          <AiNotices now={now} onOpen={onOpenAi} />
          {paused.length > 0 && (
            <section class="np-sec">
              <div class="np-head">中断中</div>
              {paused.map((p) => (
                <div class="np-row" key={p.title}>
                  <span class="np-title" title={p.title}>
                    {p.meeting ? "会議 " : ""}
                    {p.title}
                  </span>
                  <span class="np-time">{p.day && p.day !== ymd(now) ? `${p.day.slice(5).replace("-", "/")} ` : ""}{p.at}</span>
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
          {error && <div class="rec-error">{error}</div>}
          <Tweets now={now} onOpen={onOpen} />
        </div>
      ) : (
        <div class="right-body">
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

          <Timeline
            plan={plan}
            blocks={blocks}
            now={now}
            isToday={offset === 0}
            busy={busy}
            ready={loaded}
            selected={selected}
            onSelect={(s) => (setSelected(s), setCursor(null), setDraft(null))}
            cursor={cursor}
            onCursor={setCursor}
            onCopyDrag={copyDrag}
            onCreate={(k, m, e) => (setSelected(null), setCursor(null), setDraft(blank(k, m, e)))}
            onRetime={retimeBlock}
            onOpenBlock={(b) => {
              const t = blockTarget(b, viewPath);
              if (t.line) reveal(t.path, t.line, "");
              onOpen(t.path);
            }}
            teams={(p) => (offset === 0 ? outlook?.events.find((e) => e.start === p.start && e.title === p.title)?.teams : undefined) ?? undefined}
            draft={draft}
            editor={draft && <DraftForm draft={draft} busy={busy} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />}
          />
          {error && <div class="rec-error">{error}</div>}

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
          <OutlookPanel st={outlook} setSt={setOutlook} />
        </div>
      )}
    </aside>
  );
}

/** あとから入れる1件の欄（タイムラインの、その時間のすぐ下に重ねて出す） */
function DraftForm({ draft: d, busy, onChange, onSave, onCancel }: {
  draft: Draft; busy: boolean; onChange: (d: Draft) => void; onSave: (d: Draft) => void; onCancel: () => void;
}) {
  const set = (p: Partial<Draft>) => onChange({ ...d, ...p });
  const reversed = HHMM.test(d.start) && HHMM.test(d.end) && toMin(d.end) <= toMin(d.start);
  const valid = d.title.trim() && HHMM.test(d.start) && HHMM.test(d.end) && !reversed;
  return (
    <form
      class="draft"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(d);
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      {d.kind === "actual" ? (
        <RelatedInput
          class="draft-rel"
          placeholder="作業名・タスクを探す"
          action="入れる"
          title={d.title}
          related={d.related}
          autoFocus
          onTitle={(v) => set({ title: v })}
          onRelated={(v) => set({ related: v })}
          onSubmit={() => valid && onSave(d)}
        />
      ) : (
        <input class="draft-title" placeholder="予定" value={d.title} onInput={(e) => set({ title: e.currentTarget.value })} ref={autoFocus} />
      )}
      <div class="draft-row">
        <TimeInput value={d.start} onChange={(v) => set({ start: v })} />
        <span class="draft-sep">–</span>
        <TimeInput value={d.end} bad={reversed} onChange={(v) => set({ end: v })} />
        {d.kind === "actual" && (
          <button type="button" class={`draft-chip${d.meeting ? " on" : ""}`} onClick={() => set({ meeting: !d.meeting })}>
            会議
          </button>
        )}
      </div>
      {d.kind === "actual" && !d.meeting && <input class="draft-progress" placeholder="進捗" value={d.progress} onInput={(e) => set({ progress: e.currentTarget.value })} />}
      <div class="draft-btns">
        {reversed && <span class="draft-error">終了が開始より前</span>}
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
function TimeInput({ value, bad, onChange }: { value: string; bad?: boolean; onChange: (v: string) => void }) {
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
      class={`draft-time${bad ? " bad" : ""}`}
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

/** 次の一手（ホームと同じ選び方）と、先に片づけるの件数。件数を押すとホームを出す */
function NextUpRow({ onOpen, onHome }: { onOpen: (path: string) => void; onHome: () => void }) {
  const { files, t, next } = useHomeData();
  const [pick, setPick] = useState(0);
  if (!files) return null;
  const l = next.length ? next[pick % next.length] : null;
  const n = t.attention.length;
  return (
    <section class="np-sec np-next">
      <div class="np-head">
        次の一手
        <span class="fill" />
        {next.length > 1 && (
          <button class="link-btn" onClick={() => setPick((pick + 1) % next.length)}>
            ほかを選ぶ ›
          </button>
        )}
        <button class={`link-btn${n ? " warn" : ""}`} onClick={onHome}>
          先に片づける {n}件
        </button>
      </div>
      {l ? (
        <div class="np-row">
          <button class="np-title np-link" title={l.note} onClick={() => onOpen(l.item.path)}>
            {l.item.title}
          </button>
          {l.right && <span class={`np-time${l.level === "late" ? " late" : ""}`}>{l.right}</span>}
          <button class="btn small" title="作業を始める" onClick={() => (setPick(0), startWork(l.item.title, l.item.path).catch(() => false))}>
            ▶
          </button>
        </div>
      ) : (
        <div class="np-row np-none">今日やるタスクはありません</div>
      )}
    </section>
  );
}
