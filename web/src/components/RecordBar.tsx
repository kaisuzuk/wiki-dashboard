/** 記録中の作業（ステータスバーの中）：割り込み・戻る・中断・終了。割り込みの始まりと終わりは親の Claude に伝える。 */
import { useEffect, useState } from "preact/hooks";
import { aiApi } from "../api";
import { useAi } from "../ai";
import { autoFocus } from "../focus";
import { changeToday } from "../recordWork";
import { setMain, setPaused, useWorkState, type Paused } from "../workState";
import { baseTitle, hhmm, INTERRUPT, isInterrupt, startEntry, stopEntry, toMin, ymd, type LogBlock } from "../worklog";

type Props = { block: LogBlock | null; now: Date; onShowTime: () => void };
type Form = { kind: "interrupt"; memo: string; note: string } | { kind: "end"; pause: boolean; progress: string; remaining: string };

const unfilled = (v: string) => !v || v === "未記入";
const duration = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`);

export const asPaused = (b: LogBlock, at: string): Paused => ({
  title: baseTitle(b.title), meeting: b.meeting, related: b.related && b.related !== "なし" ? b.related : null, at, day: ymd(new Date()),
});

export function RecordBar({ block, now, onShowTime }: Props) {
  const { main } = useWorkState();
  const ai = useAi();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(t);
  }, [msg]);
  useEffect(() => setForm(null), [block?.start, block?.title]);

  const inInterrupt = !!block && isInterrupt(block.title);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const elapsed = block ? Math.max(0, nowMin - toMin(block.start)) : 0;
  // 戻る先の「離れる直前にやっていたこと」：どこまでかのメモと、AI の作業なら AI の今の ToDo か最後の指示
  const child = main ? ai.find((x) => x.title === main.title && x.session !== "wiki") : undefined;
  const aiLine = child ? (child.todos.find((x) => x.status === "in_progress")?.content ?? child.prompt) : "";
  const backLine = [main?.note, aiLine && `AI：${aiLine}`].filter(Boolean).join("　");

  /** 親の Claude に伝える（動いていなければ伝えない。子の AI には送らない） */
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
    setMsg({ text: `${block.start}〜${end} ${block.title}${pause ? "（中断）" : ""} を記録しました` });
    if (pause && !isInterrupt(block.title)) setPaused((ps) => [info, ...ps.filter((p) => p.title !== info.title)]);
  };

  const keys = (e: KeyboardEvent) => e.key === "Escape" && setForm(null);

  if (form?.kind === "interrupt")
    return (
      <form class="recbar" onSubmit={(e) => (e.preventDefault(), interrupt(form.memo, form.note))} onKeyDown={keys}>
        <input class="recbar-input" placeholder="割り込みの内容" value={form.memo} onInput={(e) => setForm({ ...form, memo: e.currentTarget.value })} ref={autoFocus} />
        {!inInterrupt && <input class="recbar-input" placeholder="今の作業はどこまで" value={form.note} onInput={(e) => setForm({ ...form, note: e.currentTarget.value })} />}
        <button type="submit" class="status-btn pri" disabled={busy}>
          割り込む
        </button>
        <button type="button" class="status-btn" onClick={() => setForm(null)}>
          やめる
        </button>
      </form>
    );
  if (form?.kind === "end")
    return (
      <form class="recbar" onSubmit={(e) => (e.preventDefault(), finish(form.pause, form.progress, form.remaining))} onKeyDown={keys}>
        <span class="recbar-title">{block?.title}</span>
        <input class="recbar-input" placeholder="進捗" value={form.progress} onInput={(e) => setForm({ ...form, progress: e.currentTarget.value })} ref={autoFocus} />
        <input class="recbar-input" placeholder="残課題" value={form.remaining} onInput={(e) => setForm({ ...form, remaining: e.currentTarget.value })} />
        <button type="submit" class="status-btn pri" disabled={busy}>
          {form.pause ? "中断を記録" : "終了を記録"}
        </button>
        <button type="button" class="status-btn" onClick={() => setForm(null)}>
          やめる
        </button>
      </form>
    );

  return (
    <span class="recbar">
      {block && (
        <>
          <button class={`status-btn rec${inInterrupt ? " interrupt" : ""}`} onClick={onShowTime} title="今日の時間を開く">
            <span class="rec-dot">●</span> {inInterrupt ? "割り込み中" : block.meeting ? "会議中" : "記録中"} {block.start}〜{" "}
            <span class="rec-title">{inInterrupt ? block.title.slice(INTERRUPT.length) || "割り込み" : block.title}</span>（{duration(elapsed)}）
          </button>
          <button class="status-btn" disabled={busy} onClick={() => setForm({ kind: "interrupt", memo: "", note: "" })}>
            割り込み
          </button>
          {!inInterrupt && (
            <button class="status-btn" disabled={busy} onClick={() => setForm({ kind: "end", pause: true, progress: "", remaining: "" })}>
              中断
            </button>
          )}
          <button class="status-btn" disabled={busy} onClick={() => setForm({ kind: "end", pause: false, progress: "", remaining: "" })}>
            終了
          </button>
        </>
      )}
      {main && (
        <span class="recbar-back" title={backLine ? `${main.title}\n${backLine}` : main.title}>
          <span class="recbar-back-label">戻る先{main.day !== ymd(now) ? `（${main.day.slice(5).replace("-", "/")}）` : ""}</span>
          <span class="rec-title">{main.title}</span>
          {backLine && <span class="recbar-note">{backLine}</span>}
          <button class="status-btn pri" disabled={busy} onClick={goBack}>
            戻る
          </button>
          <button class="status-btn" title="戻らない" onClick={() => setMain(null)}>
            ×
          </button>
        </span>
      )}
      {msg && <span class={msg.warn ? "memo-msg warn" : "memo-msg"}>{msg.text}</span>}
    </span>
  );
}
