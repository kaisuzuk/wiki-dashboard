/** 「いまの作業」（右サイドバーのいちばん上の、高さの変わらない枠）：記録中の作業の割り込み・戻る・中断・終了。割り込みの始まりと終わりは親の Claude に伝える。 */
import { useEffect, useState } from "preact/hooks";
import { aiApi } from "../api";
import { useAi } from "../ai";
import { autoFocus } from "../focus";
import { changeToday, startWork } from "../recordWork";
import { loadOptions } from "./RightSidebar";
import { setMain, setPaused, useWorkState, type Paused } from "../workState";
import { baseTitle, fromMin, hhmm, parseLog, running, INTERRUPT, isInterrupt, startEntry, stopEntry, toMin, unfilled, ymd, type LogBlock } from "../worklog";

type Props = { text: string | null; now: Date };
type Form = { kind: "interrupt"; memo: string; note: string } | { kind: "end"; pause: boolean; progress: string; remaining: string };

const duration = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`);

export const asPaused = (b: LogBlock, at: string): Paused => ({
  title: baseTitle(b.title), meeting: b.meeting, related: b.related && b.related !== "なし" ? b.related : null, at, day: ymd(new Date()),
});

export function NowCard({ text, now }: Props) {
  const block = text ? running(text) : null;
  const last = text ? parseLog(text).filter((b) => b.end !== null).sort((a, b) => toMin(a.end!) - toMin(b.end!)).pop() ?? null : null;
  const { main } = useWorkState();
  const ai = useAi();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  // 記録していないときの入力欄（作業名と関連）
  const [title, setTitle] = useState("");
  const [related, setRelated] = useState("");
  const [options, setOptions] = useState<{ path: string; label: string }[]>([]);
  const start = async () => {
    const t = title.trim();
    if (!t || busy) return;
    setBusy(true);
    const ok = await startWork(t, related || null).catch(() => false);
    setBusy(false);
    if (ok) (setTitle(""), setRelated(""));
    else setMsg({ text: "作業記録を始められませんでした", warn: true });
  };

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(t);
  }, [msg]);
  useEffect(() => setForm(null), [block?.start, block?.title]);

  const inInterrupt = !!block && isInterrupt(block.title);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const elapsed = block ? Math.max(0, nowMin - toMin(block.start)) : 0;
  // 戻る先の「離れる直前にやっていたこと」：どこまでかのメモ
  const backLine = main?.note ?? "";

  /** 親の Claude に伝える（動いていなければ伝えない） */
  const tellParent = (text: string) => {
    const parent = ai.find((x) => x.session === "wiki" && x.agent === "claude" && x.state !== "stopped");
    if (parent) aiApi.ask(parent.term, text).catch(() => undefined);
  };

  const run = async (change: (t: string) => string) => {
    setBusy(true);
    try {
      if (await changeToday(change)) return true;
      throw new Error("conflict");
    } catch {
      setMsg({ text: "Daily に書き込めませんでした", warn: true });
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** 割り込み：記録中の作業を中断にして割り込みを始める。メインは戻る先に残す（割り込み中の割り込みは入れ子にしない） */
  const interrupt = async (memoIn: string, noteIn: string) => {
    if (!block || busy) return;
    const time = hhmm(new Date());
    const memo = memoIn.replace(/\s+/g, " ").trim();
    const title = memo ? `${INTERRUPT}${memo}` : "割り込み";
    const fromMain = !isInterrupt(block.title);
    const note = noteIn.trim();
    const ok = await run((t) => startEntry(stopEntry(t, time, fromMain ? { pause: true, progress: note || undefined } : {}), time, { title, meeting: false, related: null }));
    if (!ok) return;
    setForm(null);
    const back = fromMain ? baseTitle(block.title) : main?.title;
    if (fromMain) setMain({ ...asPaused(block, time), day: ymd(new Date()), note: note || (unfilled(block.progress) ? "" : block.progress) });
    tellParent(
      `【割り込みの記録】${time} に割り込み「${memo || "（内容なし）"}」が入りました。${back ? `「${back}」は中断して、あとで戻ります。` : ""}Daily の作業ログには記録済みです。返事は不要です。`,
    );
  };

  /** 戻る：割り込みを終えてメインを同じ時刻から再開する（割り込みでない作業が記録中なら中断中に入れる） */
  const goBack = async () => {
    if (!main || busy) return;
    const time = hhmm(new Date());
    const prev = block && !isInterrupt(block.title) && baseTitle(block.title) !== main.title ? asPaused(block, time) : null;
    const left = block && isInterrupt(block.title) ? block : null;
    const ok = await run((t) => startEntry(stopEntry(t, time, { pause: !!prev }), time, { title: main.title, meeting: main.meeting, related: main.related }));
    if (!ok) return;
    setForm(null);
    setMain(null);
    setPaused((ps) => [...(prev ? [prev] : []), ...ps.filter((p) => p.title !== main.title && p.title !== prev?.title)]);
    tellParent(
      `【割り込みの記録】${time} に割り込み${left ? `「${left.title.slice(INTERRUPT.length) || "割り込み"}」（${left.start}〜${time}）` : ""}を終えて「${main.title}」に戻りました。割り込みに関係するタスクがあれば、残課題やメモに反映してください。`,
    );
  };

  const finish = async (pause: boolean, progress: string, remaining: string) => {
    if (!block || busy) return;
    const end = hhmm(new Date());
    const info = asPaused(block, end);
    if (!(await run((t) => stopEntry(t, end, { progress, remaining, pause })))) return;
    setForm(null);
    const shown = toMin(end) > toMin(block.start) ? end : fromMin(toMin(block.start) + 1);
    setMsg({ text: `${block.start}〜${shown} ${block.title}${pause ? "（中断）" : ""} を記録しました` });
    if (pause && !isInterrupt(block.title)) setPaused((ps) => [info, ...ps.filter((p) => p.title !== info.title)]);
  };

  const keys = (e: KeyboardEvent) => e.key === "Escape" && setForm(null);
  const label = inInterrupt ? "● 割り込み中" : block?.meeting ? "● 会議中" : "● 記録中";
  const name = block ? (inInterrupt ? block.title.slice(INTERRUPT.length) || "割り込み" : block.title) : "";

  const backBox = main && !form && (
    <div class="rec-back">
      <div class="rec-back-main">
        <div class="rec-back-label">戻る先{main.day !== ymd(now) ? `（${main.day.slice(5).replace("-", "/")}）` : ""}</div>
        <div class="rec-back-line" title={[main.title, backLine].filter(Boolean).join("　")}>
          <b>{main.title}</b>
          {backLine && <span class="rec-back-note">　{backLine}</span>}
        </div>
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
  );

  const body = !block ? (
    <div class="now-idle">
      <div class="now-idle-title">記録していません</div>
      <div class="now-start">
        <input
          placeholder="作業名"
          value={title}
          disabled={busy}
          onInput={(e) => setTitle(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.isComposing && start()}
        />
        <select
          value={related}
          title="関連"
          onFocus={() => options.length || loadOptions().then(setOptions)}
          onChange={(e) => setRelated(e.currentTarget.value)}
        >
          <option value="">関連なし</option>
          {options.map((o) => (
            <option key={o.path} value={o.path}>
              {o.label}
            </option>
          ))}
        </select>
        <button class="btn small pri" disabled={busy || !title.trim()} onClick={start}>
          開始
        </button>
      </div>
      {last && (
        <div class="rec-time" title={last.title}>
          最後の記録：{last.end} {last.title}
        </div>
      )}
      {backBox}
    </div>
  ) : (
    <div class={`rec-card${block.meeting ? " meeting" : ""}${inInterrupt ? " interrupt" : ""}`}>
      <div class="rec-label">
        {label}
        <span class="rec-time">
          {block.start}〜（{duration(elapsed)}）
        </span>
      </div>
      <div class="rec-title">{name}</div>
      {backBox}
      {form?.kind === "interrupt" ? (
        <form class="rec-form" onSubmit={(e) => (e.preventDefault(), interrupt(form.memo, form.note))} onKeyDown={keys}>
          <input placeholder="割り込みの内容" value={form.memo} onInput={(e) => setForm({ ...form, memo: e.currentTarget.value })} ref={autoFocus} />
          {!inInterrupt && <input placeholder="今の作業はどこまで" value={form.note} onInput={(e) => setForm({ ...form, note: e.currentTarget.value })} />}
          <div class="rec-btns">
            <button type="button" class="btn" onClick={() => setForm(null)}>
              やめる
            </button>
            <button type="submit" class="btn pri" disabled={busy}>
              割り込む
            </button>
          </div>
        </form>
      ) : form?.kind === "end" ? (
        <form class="rec-form" onSubmit={(e) => (e.preventDefault(), finish(form.pause, form.progress, form.remaining))} onKeyDown={keys}>
          <input placeholder="進捗" value={form.progress} onInput={(e) => setForm({ ...form, progress: e.currentTarget.value })} ref={autoFocus} />
          <input placeholder="残課題" value={form.remaining} onInput={(e) => setForm({ ...form, remaining: e.currentTarget.value })} />
          <div class="rec-btns">
            <button type="button" class="btn" onClick={() => setForm(null)}>
              やめる
            </button>
            <button type="submit" class="btn pri" disabled={busy}>
              {form.pause ? "中断を記録" : "終了を記録"}
            </button>
          </div>
        </form>
      ) : (
        <div class="rec-btns">
          <button class="btn" disabled={busy} onClick={() => setForm({ kind: "interrupt", memo: "", note: "" })}>
            割り込み
          </button>
          <span class="fill" />
          {!inInterrupt && (
            <button class="btn" disabled={busy} onClick={() => setForm({ kind: "end", pause: true, progress: "", remaining: "" })}>
              中断
            </button>
          )}
          <button class={`btn${inInterrupt && main ? "" : " pri"}`} disabled={busy} onClick={() => setForm({ kind: "end", pause: false, progress: "", remaining: "" })}>
            終了
          </button>
        </div>
      )}
    </div>
  );

  return (
    <section class="now">
      <div class="now-head">
        いまの作業
        {msg && <span class={msg.warn ? "now-msg warn" : "now-msg"}>{msg.text}</span>}
      </div>
      {body}
    </section>
  );
}
