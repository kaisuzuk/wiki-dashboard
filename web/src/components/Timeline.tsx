import { useEffect, useRef, useState } from "preact/hooks";
import { fromMin, toMin, type LogBlock, type PlanItem } from "../worklog";

type Props = {
  view: "actual" | "plan";
  plan: PlanItem[];
  blocks: LogBlock[];
  now: Date;
  isToday: boolean;
  busy: boolean;
  ready: boolean;
  /** 予定を押した（実績に入れる） */
  onPickPlan: (p: PlanItem) => void;
  /** 実績をダブルクリックした（同じ内容をすぐ後ろに入れる） */
  onCopyBlock: (b: LogBlock) => void;
  /** 空いているところをダブルクリックした（その時刻から入れる） */
  onCreate: (minute: number) => void;
  onRetime: (b: LogBlock, start: string, end: string | null) => Promise<unknown>;
};
type Mode = "move" | "start" | "end";
type Drag = { key: number; mode: Mode; y0: number; delta: number; moved: boolean };

const PX = 1; // 1分あたりの高さ（1時間 60px、5分 5px）
const STEP = 5;
const LABEL_MIN = 36; // これより低いブロックは時刻の行を省く
const snap = (m: number) => Math.round(m / STEP) * STEP;
const unfilled = (v: string) => !v || v === "未記入";

/** 予定と実績のタイムライン（F-39）。実績は上下の端と本体をドラッグして5分単位で調整する。 */
export function Timeline({ view, plan, blocks, now, isToday, busy, ready, onPickPlan, onCopyBlock, onCreate, onRetime }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [saving, setSaving] = useState<{ key: number; start: number; end: number | null } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const endOf = (b: LogBlock, s: number) => (b.end !== null ? toMin(b.end) : isToday ? Math.max(nowMin, s + 1) : s);

  const times = [...plan.flatMap((p) => [p.start, p.end ?? p.start]), ...blocks.flatMap((b) => [b.start, b.end ?? b.start])].map(toMin);
  const from = Math.min(8, ...times.map((t) => Math.floor(t / 60))) * 60;
  const to = Math.max(19, ...times.map((t) => Math.ceil(t / 60)), isToday ? Math.ceil((nowMin + 1) / 60) : 0) * 60;
  const y = (m: number) => (m - from) * PX;
  const hours = Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from / 60 + i);

  // 読み込んだら、今日は今の時刻、ほかの日は最初の記録が見えるようにする
  useEffect(() => {
    if (!ready || !box.current) return;
    const first = blocks.length ? toMin(blocks[0].start) : 9 * 60;
    const target = isToday ? y(nowMin) - box.current.clientHeight / 2 : y(first) - 20;
    box.current.scrollTop = Math.max(0, target);
  }, [ready, isToday]);

  /** ドラッグ中・保存中の見た目の時刻 */
  const span = (b: LogBlock, key: number): { start: number; end: number | null } => {
    if (saving?.key === key) return saving;
    const s = toMin(b.start);
    const e = b.end === null ? null : toMin(b.end);
    if (drag?.key !== key || !drag.moved) return { start: s, end: e };
    const d = drag.delta;
    if (e === null) return { start: Math.min(snap(s + d), nowMin), end: null }; // 記録中は開始だけ
    if (drag.mode === "move") {
      const ns = snap(s + d);
      return { start: ns, end: ns + (e - s) };
    }
    if (drag.mode === "start") return { start: Math.min(snap(s + d), e - STEP), end: e };
    return { start: s, end: Math.max(snap(e + d), s + STEP) };
  };

  const down = (e: PointerEvent, key: number, mode: Mode) => {
    if (busy || saving) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ key, mode, y0: e.clientY, delta: 0, moved: false });
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    setDrag({ ...drag, delta: dy / PX, moved: drag.moved || Math.abs(dy) >= 3 });
  };
  const up = async (b: LogBlock, key: number) => {
    if (!drag) return;
    const next = span(b, key);
    setDrag(null);
    if (!drag.moved) return;
    const start = fromMin(next.start);
    const end = next.end === null ? null : fromMin(next.end);
    if (start === b.start && end === b.end) return;
    setSaving({ key, ...next });
    await onRetime(b, start, end);
    setSaving(null);
  };

  const empty = view === "actual" ? blocks.length === 0 : plan.length === 0;

  return (
    <div class="sched" ref={box}>
      <div
        class="sched-body"
        style={{ height: `${(to - from) * PX + 16}px` }}
        onDblClick={(e) => {
          if ((e.target as HTMLElement).closest(".sched-item")) return;
          const top = (e.currentTarget as HTMLElement).getBoundingClientRect().top;
          onCreate(Math.floor((from + (e.clientY - top) / PX) / 15) * 15);
        }}
      >
        {hours.map((h) => (
          <div class="sched-hour" key={h} style={{ top: `${y(h * 60)}px` }}>
            {!(isToday && Math.abs(h * 60 - nowMin) <= 12) && <span>{h}:00</span>}
          </div>
        ))}
        {empty && <div class="sched-empty">ありません</div>}

        {view === "plan" &&
          plan.map((p, i) => {
            const s = toMin(p.start);
            const e = p.end ? toMin(p.end) : s + 30;
            const h = Math.max((e - s) * PX, 20);
            return (
              <button
                key={`p${i}`}
                class={`sched-item plan${isToday && e <= nowMin ? " past" : ""}`}
                style={{ top: `${y(s)}px`, height: `${h}px` }}
                title={`${p.start}〜${p.end ?? ""} ${p.title}`}
                onClick={() => onPickPlan(p)}
              >
                {h >= LABEL_MIN && (
                  <span class="sched-time">
                    {p.start}〜{p.end ?? ""}
                    {p.outlook ? " Outlook" : ""}
                  </span>
                )}
                <span class="sched-title">{p.title}</span>
              </button>
            );
          })}

        {view === "actual" &&
          blocks.map((b) => {
            const key = b.line;
            const v = span(b, key);
            const end = v.end ?? endOf(b, v.start);
            const h = Math.max((end - v.start) * PX, 20);
            const active = drag?.key === key && drag.moved;
            return (
              <div
                key={`b${key}`}
                class={`sched-item actual${b.meeting ? " meeting" : ""}${b.end === null ? " running" : ""}${active ? " dragging" : ""}${saving?.key === key ? " saving" : ""}`}
                style={{ top: `${y(v.start)}px`, height: `${h}px` }}
                title={`${b.start}〜${b.end ?? "記録中"} ${b.title}\n進捗: ${b.progress || "未記入"}`}
                onDblClick={() => onCopyBlock(b)}
                onPointerDown={(e) => down(e, key, b.end === null ? "start" : "move")}
                onPointerMove={move}
                onPointerUp={() => up(b, key)}
                onPointerCancel={() => setDrag(null)}
              >
                <span class="grip top" onPointerDown={(e) => down(e, key, "start")} onPointerMove={move} onPointerUp={() => up(b, key)} />
                {(h >= LABEL_MIN || active) && (
                  <span class="sched-time">
                    {fromMin(v.start)}〜{v.end === null ? "" : fromMin(v.end)}
                  </span>
                )}
                <span class="sched-title">
                  {unfilled(b.progress) && <span class="badge">未記入</span>}
                  {b.title}
                </span>
                {b.end !== null && <span class="grip bottom" onPointerDown={(e) => down(e, key, "end")} onPointerMove={move} onPointerUp={() => up(b, key)} />}
              </div>
            );
          })}

        {isToday && nowMin >= from && nowMin <= to && (
          <div class="sched-now" style={{ top: `${y(nowMin)}px` }}>
            <span>{fromMin(nowMin)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
