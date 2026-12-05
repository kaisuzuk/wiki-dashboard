import { useEffect, useRef, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { events } from "../events";
import { dailyPath, hhmm, newDaily, parseLog, parsePlan, relatedLink, retime, running, startEntry, stopEntry, ymd, type LogBlock, type PlanItem, type StartInput, type StopInput } from "../worklog";
import { Timeline } from "./Timeline";

type Props = { onClose: () => void; onOpen: (path: string) => void; activePath: string | null };
type Paused = StartInput & { at: string };
type Ending = { pause: boolean; progress: string; remaining: string };

const PAUSED_KEY = "wikidash.paused";
const TEMPLATE = "_templates/daily.md";

function loadPaused(): Paused[] {
  try {
    const v = JSON.parse(localStorage.getItem(PAUSED_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const minutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

/** 関連に選べるノート（Daily 以外の Markdown） */
const relatable = (p: string | null): p is string => !!p && p.toLowerCase().endsWith(".md") && !p.startsWith("1_daily/");

/** 今日の時間：作業記録の開始・終了・中断（F-38）と、今日の作業ログ。 */
export function RightSidebar({ onClose, onOpen, activePath }: Props) {
  const [now, setNow] = useState(() => new Date());
  const [file, setFile] = useState<FileData | null>(null);
  const [title, setTitle] = useState("");
  const [meeting, setMeeting] = useState(false);
  const [withRelated, setWithRelated] = useState(true);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [paused, setPaused] = useState<Paused[]>(loadPaused);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [next, setNext] = useState<PlanItem | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const path = dailyPath(now);
  const load = () => api.readOrNull(path).then((f) => (setFile(f), setLoaded(true)), () => setError("Daily を読み込めませんでした"));

  useEffect(() => {
    load();
    return events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === path)) load();
    });
  }, [path]);

  useEffect(() => {
    try {
      localStorage.setItem(PAUSED_KEY, JSON.stringify(paused));
    } catch {
      /* 覚えられない環境では今の画面だけ */
    }
  }, [paused]);

  /** 最新の Daily に変更をかけて保存する。ほかで変わっていたら読み直してかけ直す。 */
  const mutate = async (change: (text: string) => string) => {
    setBusy(true);
    setError(null);
    try {
      for (let i = 0; i < 3; i++) {
        let cur = await api.readOrNull(path);
        const base = cur?.hash ?? null;
        if (!cur) {
          const tpl = await api.readOrNull(TEMPLATE).catch(() => null);
          cur = { path, text: newDaily(tpl?.text ?? null, ymd(new Date())), hash: "", mtime: 0 };
        }
        const text = change(cur.text);
        try {
          const r = await api.write(path, text, base);
          setFile({ path, text, hash: r.hash, mtime: r.mtime });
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

  const current = file ? running(file.text) : null;
  const blocks = file ? parseLog(file.text) : [];
  const plan = file ? parsePlan(file.text) : [];
  const related = withRelated && relatable(activePath) ? activePath : null;

  const start = async (input: StartInput) => {
    if (!input.title.trim() || busy) return;
    const ok = await mutate((t) => startEntry(t, hhmm(new Date()), input));
    if (ok) {
      setTitle("");
      setMeeting(false);
      setEnding(null);
      setNext(null);
      setPaused((ps) => ps.filter((p) => p.title !== input.title));
    }
  };

  const finish = async (e: Ending) => {
    if (!current) return;
    const info: Paused = { title: current.title, meeting: current.meeting, related: current.related && current.related !== "なし" ? current.related : null, at: hhmm(new Date()) };
    const input: StopInput = { progress: e.progress, remaining: e.remaining };
    if (await mutate((t) => stopEntry(t, hhmm(new Date()), input))) {
      setEnding(null);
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

  const retimeBlock = (b: LogBlock, start: string, end: string | null) => mutate((t) => retime(t, b, start, end));

  const date = now.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
  const elapsed = current ? Math.max(0, now.getHours() * 60 + now.getMinutes() - minutes(current.start)) : 0;

  return (
    <aside class="right">
      <div class="right-head">
        <span class="pane-title">{date}</span>
        <span class="fill" />
        <button class="link-btn" onClick={() => file && onOpen(path)} disabled={!file}>
          Daily を開く
        </button>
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
                {current.start}〜（{Math.floor(elapsed / 60) ? `${Math.floor(elapsed / 60)}時間` : ""}
                {elapsed % 60}分）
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
              <input ref={titleRef} placeholder="作業名を入れて開始（予定を押しても入ります）" value={title} onInput={(e) => setTitle(e.currentTarget.value)} />
              <div class="seg" role="radiogroup" aria-label="種別">
                {(["作業", "会議"] as const).map((k) => (
                  <button type="button" role="radio" aria-checked={meeting === (k === "会議")} class={`seg-btn${meeting === (k === "会議") ? " on" : ""}`} onClick={() => setMeeting(k === "会議")} key={k}>
                    {k}
                  </button>
                ))}
              </div>
              {relatable(activePath) && (
                <label class="rec-check" title={activePath}>
                  <input type="checkbox" checked={withRelated} onChange={(e) => setWithRelated(e.currentTarget.checked)} />
                  関連：{activePath.split("/").pop()}
                </label>
              )}
              <button type="submit" class="btn pri" disabled={busy || !title.trim()}>
                開始
              </button>
            </form>
          )}
          {error && <div class="rec-error">{error}</div>}
        </section>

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

        <Timeline plan={plan} blocks={blocks} now={now} busy={busy} ready={loaded} onPickPlan={pickPlan} onRetime={retimeBlock} onOpenDaily={() => file && onOpen(path)} />
      </div>
    </aside>
  );
}
