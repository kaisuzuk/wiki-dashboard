import type { ComponentChildren } from "preact";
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
  /** 選んでいるブロック（押すと選ぶ。Ctrl+C・Delete の対象） */
  selected: Sel | null;
  onSelect: (s: Sel | null) => void;
  /** 空いているところを押した時刻（Ctrl+V で貼る位置） */
  cursor: number | null;
  onCursor: (m: number | null) => void;
  /** Ctrl・Option・⌘ を押しながらドラッグした（元を残して、その時間に複製する） */
  onCopyDrag: (b: LogBlock, start: string, end: string) => void;
  /** 空いているところをドラッグかダブルクリックした（その時間で入れる） */
  onCreate: (start: number, end?: number) => void;
  onRetime: (b: LogBlock, start: string, end: string | null) => Promise<unknown>;
  /** 入れようとしている時間（タイムラインの上にその場で出す） */
  draft?: { start: string; end: string } | null;
  /** 入れる欄（draft の時間のすぐ下に重ねて出す。タイムラインは動かさない） */
  editor?: ComponentChildren;
};
export type Sel = { kind: "actual" | "plan"; start: string; end: string | null; title: string };
type Mode = "move" | "start" | "end";
type Drag = { key: number; mode: Mode; y0: number; delta: number; moved: boolean; copy: boolean };
type Pick = { m0: number; m1: number };
type Lane = { col: number; cols: number };

const PX = 1.2; // 1分あたりの高さ（1時間 72px）
const STEP = 5;
const MIN_H = 18; // ブロックのいちばん低い高さ
const ONE_LINE = 34; // これより低いブロックは時刻と名前を1行にする
const EDITOR_H = 150; // 入れる欄のおおよその高さ（下にはみ出すなら上に出す）
const snap = (m: number) => Math.round(m / STEP) * STEP;
const unfilled = (v: string) => !v || v === "未記入";

/** 重なるものを横に並べる：表示上の上端・下端で重なりをまとめ、列を割り当てる */
export function lanes<T>(items: T[], top: (t: T) => number, bottom: (t: T) => number): Map<T, Lane> {
  const out = new Map<T, Lane>();
  const sorted = [...items].sort((a, b) => top(a) - top(b));
  let group: T[] = [];
  let ends: number[] = [];
  let groupEnd = -Infinity;
  const flush = () => {
    for (const t of group) out.get(t)!.cols = ends.length;
    group = [];
    ends = [];
  };
  for (const t of sorted) {
    if (top(t) >= groupEnd) flush();
    let col = ends.findIndex((e) => e <= top(t));
    if (col < 0) col = ends.push(0) - 1;
    ends[col] = bottom(t);
    out.set(t, { col, cols: 1 });
    group.push(t);
    groupEnd = Math.max(groupEnd, bottom(t));
  }
  flush();
  return out;
}

const place = (top: number, h: number, l?: Lane) => ({
  top: `${top}px`,
  height: `${h}px`,
  left: l && l.cols > 1 ? `calc(var(--gutter) + (100% - var(--gutter)) * ${l.col / l.cols})` : undefined,
  width: l && l.cols > 1 ? `calc((100% - var(--gutter)) / ${l.cols} - 2px)` : undefined,
});

/** 予定と実績のタイムライン（F-39）。実績は上下の端と本体をドラッグして5分単位で調整する。空いているところをドラッグかダブルクリックすると、その時間で入れる欄が出る。 */
export const same = (s: Sel | null, kind: Sel["kind"], x: { start: string; end: string | null; title: string }) =>
  !!s && s.kind === kind && s.start === x.start && s.end === x.end && s.title === x.title;

export function Timeline({ view, plan, blocks, now, isToday, busy, ready, selected, onSelect, cursor, onCursor, onCopyDrag, onCreate, onRetime, draft, editor }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [saving, setSaving] = useState<{ key: number; start: number; end: number | null } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const endOf = (b: LogBlock, s: number) => (b.end !== null ? toMin(b.end) : isToday ? Math.max(nowMin, s + 1) : s);

  const times = [...plan.flatMap((p) => [p.start, p.end ?? p.start]), ...blocks.flatMap((b) => [b.start, b.end ?? b.start]), ...(draft ? [draft.start, draft.end] : [])].map(toMin);
  const from = Math.min(8, ...times.map((t) => Math.floor(t / 60))) * 60;
  const to = Math.max(19, ...times.map((t) => Math.ceil(t / 60)), isToday ? Math.ceil((nowMin + 1) / 60) : 0) * 60;
  const y = (m: number) => (m - from) * PX;
  const hours = Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from / 60 + i);
  const height = (to - from) * PX + 16;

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
    if (drag?.key !== key || !drag.moved || drag.copy) return { start: s, end: e };
    const d = drag.delta;
    if (e === null) return { start: Math.min(snap(s + d), nowMin), end: null }; // 記録中は開始だけ
    if (drag.mode === "move") {
      const ns = snap(s + d);
      return { start: ns, end: ns + (e - s) };
    }
    if (drag.mode === "start") return { start: Math.min(snap(s + d), e - STEP), end: e };
    return { start: s, end: Math.max(snap(e + d), s + STEP) };
  };

  const down = (e: PointerEvent, b: LogBlock, mode: Mode) => {
    if (busy || saving || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    box.current?.focus({ preventScroll: true });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const copy = mode === "move" && b.end !== null && (e.altKey || e.ctrlKey || e.metaKey);
    setDrag({ key: b.line, mode, y0: e.clientY, delta: 0, moved: false, copy });
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    setDrag({ ...drag, delta: dy / PX, moved: drag.moved || Math.abs(dy) >= 3 });
  };
  /** 複製のドラッグで置こうとしている時間 */
  const copySpan = (b: LogBlock) => {
    if (!drag?.copy || !drag.moved || drag.key !== b.line || b.end === null) return null;
    const s = toMin(b.start);
    const ns = snap(s + drag.delta);
    return { start: ns, end: ns + (toMin(b.end) - s) };
  };
  const up = async (b: LogBlock, key: number) => {
    if (!drag) return;
    const next = span(b, key);
    const copied = copySpan(b);
    setDrag(null);
    if (!drag.moved) {
      onSelect({ kind: "actual", start: b.start, end: b.end, title: b.title });
      return;
    }
    if (copied) {
      onCopyDrag(b, fromMin(copied.start), fromMin(copied.end));
      return;
    }
    const start = fromMin(next.start);
    const end = next.end === null ? null : fromMin(next.end);
    if (start === b.start && end === b.end) return;
    setSaving({ key, ...next });
    await onRetime(b, start, end);
    setSaving(null);
  };

  // 空いているところ：ドラッグで時間を選ぶ
  const minuteAt = (clientY: number) => from + (clientY - body.current!.getBoundingClientRect().top) / PX;
  const isEmpty = (t: EventTarget | null) => !(t as HTMLElement).closest(".sched-item, .sched-editor");
  const pickDown = (e: PointerEvent) => {
    if (!isEmpty(e.target) || e.button !== 0) return;
    box.current?.focus({ preventScroll: true });
    const m = Math.floor(minuteAt(e.clientY) / STEP) * STEP;
    setPick({ m0: m, m1: m });
  };
  const pickMove = (e: PointerEvent) => {
    if (!pick) return;
    if (!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setPick({ ...pick, m1: snap(minuteAt(e.clientY)) });
  };
  const pickUp = () => {
    if (!pick) return;
    const a = Math.min(pick.m0, pick.m1);
    const b = Math.max(pick.m0, pick.m1);
    setPick(null);
    if (b - a >= 10) onCreate(a, b);
    else {
      onSelect(null);
      onCursor(Math.floor(pick.m0 / 15) * 15);
    }
  };

  const shownBlocks = view === "actual" ? blocks : [];
  const shownPlan = view === "plan" ? plan : [];
  const geo = new Map<LogBlock | PlanItem, { top: number; h: number }>();
  for (const b of shownBlocks) {
    const v = span(b, b.line);
    const end = v.end ?? endOf(b, v.start);
    geo.set(b, { top: y(v.start), h: Math.max((end - v.start) * PX, MIN_H) });
  }
  for (const p of shownPlan) {
    const s = toMin(p.start);
    const e = p.end ? toMin(p.end) : s + 30;
    geo.set(p, { top: y(s), h: Math.max((e - s) * PX, MIN_H) });
  }
  // ドラッグ中のブロックは列の割り当てから外し、幅いっぱいで上に重ねる（ほかのブロックが動かないように）
  const dragging = drag?.moved && !drag.copy ? shownBlocks.find((x) => x.line === drag.key) : undefined;
  const copying = drag?.moved && drag.copy ? shownBlocks.find((x) => x.line === drag.key) : undefined;
  const copied = copying ? copySpan(copying) : null;
  const lane = lanes([...geo.keys()].filter((t) => t !== dragging), (t) => geo.get(t)!.top, (t) => geo.get(t)!.top + geo.get(t)!.h);

  const ghost = pick
    ? { s: Math.min(pick.m0, pick.m1), e: Math.max(pick.m0, pick.m1, Math.min(pick.m0, pick.m1) + 15) }
    : draft
      ? { s: toMin(draft.start), e: Math.max(toMin(draft.end), toMin(draft.start) + STEP) }
      : null;
  // ドラッグ中の時間：離したときの開始・終了を、目盛りの線と時刻で示す
  const live = (() => {
    if (pick && pick.m1 !== pick.m0) return { s: Math.min(pick.m0, pick.m1), e: Math.max(pick.m0, pick.m1) };
    if (copied) return { s: copied.start, e: copied.end };
    const b = dragging;
    if (!b) return null;
    const v = span(b, b.line);
    return { s: v.start, e: v.end };
  })();
  const len = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ""}` : `${m}分`);
  const editorTop = draft && ghost ? (y(ghost.e) + 6 + EDITOR_H > height ? Math.max(0, y(ghost.s) - EDITOR_H - 6) : y(ghost.e) + 6) : 0;

  return (
    <div class="sched" ref={box} tabIndex={-1}>
      <div
        class={`sched-body${pick ? " picking" : ""}`}
        ref={body}
        style={{ height: `${height}px` }}
        onPointerDown={pickDown}
        onPointerMove={pickMove}
        onPointerUp={pickUp}
        onPointerCancel={() => setPick(null)}
        onDblClick={(e) => isEmpty(e.target) && onCreate(Math.floor(minuteAt(e.clientY) / 15) * 15)}
      >
        {hours.map((h) => (
          <div class="sched-hour" key={h} style={{ top: `${y(h * 60)}px` }}>
            {!(isToday && Math.abs(h * 60 - nowMin) <= 12) && <span>{h}:00</span>}
          </div>
        ))}
        {hours.slice(0, -1).map((h) => (
          <div class="sched-half" key={`h${h}`} style={{ top: `${y(h * 60 + 30)}px` }} />
        ))}

        {shownPlan.map((p, i) => {
          const g = geo.get(p)!;
          const one = g.h < ONE_LINE;
          return (
            <button
              key={`p${i}`}
              class={`sched-item plan${isToday && toMin(p.end ?? p.start) <= nowMin ? " past" : ""}${one ? " one" : ""}${same(selected, "plan", p) ? " selected" : ""}`}
              style={place(g.top, g.h, lane.get(p))}
              title={`${p.start}〜${p.end ?? ""} ${p.title}`}
              onClick={() => onSelect({ kind: "plan", start: p.start, end: p.end, title: p.title })}
            >
              <span class="sched-time">{one ? p.start : `${p.start}〜${p.end ?? ""}`}</span>
              <span class="sched-title">{p.title}</span>
            </button>
          );
        })}

        {shownBlocks.map((b) => {
          const key = b.line;
          const v = span(b, key);
          const g = geo.get(b)!;
          const one = g.h < ONE_LINE;
          const active = drag?.key === key && drag.moved;
          return (
            <div
              key={`b${key}`}
              class={`sched-item actual${b.meeting ? " meeting" : ""}${b.end === null ? " running" : ""}${active ? " dragging" : ""}${saving?.key === key ? " saving" : ""}${one ? " one" : ""}${same(selected, "actual", b) ? " selected" : ""}`}
              style={place(g.top, g.h, lane.get(b))}
              title={`${b.start}〜${b.end ?? ""} ${b.title}\n進捗: ${b.progress || "未記入"}`}
              onPointerDown={(e) => down(e, b, b.end === null ? "start" : "move")}
              onPointerMove={move}
              onPointerUp={() => up(b, key)}
              onPointerCancel={() => setDrag(null)}
            >
              <span class="grip top" onPointerDown={(e) => down(e, b, "start")} onPointerMove={move} onPointerUp={() => up(b, key)} />
              <span class="sched-time">{one ? fromMin(v.start) : `${fromMin(v.start)}〜${v.end === null ? "" : fromMin(v.end)}`}</span>
              <span class="sched-title">
                {unfilled(b.progress) && b.end !== null && <span class="badge" title="進捗が未記入" />}
                {b.title}
              </span>
              {b.end !== null && <span class="grip bottom" onPointerDown={(e) => down(e, b, "end")} onPointerMove={move} onPointerUp={() => up(b, key)} />}
            </div>
          );
        })}

        {copying && copied && (
          <div class={`sched-item actual dragging copy${copying.meeting ? " meeting" : ""}`} style={place(y(copied.start), Math.max((copied.end - copied.start) * PX, MIN_H))}>
            <span class="sched-time">{fromMin(copied.start)}〜{fromMin(copied.end)}</span>
            <span class="sched-title">{copying.title}</span>
          </div>
        )}
        {cursor !== null && !draft && !pick && (
          <div class="sched-cursor" style={{ top: `${y(cursor)}px` }}>
            <span>{fromMin(cursor)}</span>
          </div>
        )}
        {ghost && (
          <div class="sched-ghost" style={{ top: `${y(ghost.s)}px`, height: `${(ghost.e - ghost.s) * PX}px` }}>
            <span hidden={!!live}>
              {fromMin(ghost.s)}〜{fromMin(ghost.e)}
            </span>
          </div>
        )}
        {live && (
          <>
            <div class="sched-guide" style={{ top: `${y(live.s)}px` }}>
              <span>{fromMin(live.s)}</span>
            </div>
            {live.e !== null && (
              <div class="sched-guide" style={{ top: `${y(live.e)}px` }}>
                <span>{fromMin(live.e)}</span>
              </div>
            )}
            <div class="sched-tip" style={{ top: `${Math.max(0, y(live.s) - 26)}px` }}>
              {fromMin(live.s)}〜{live.e === null ? "" : `${fromMin(live.e)}（${len(live.e - live.s)}）`}
            </div>
          </>
        )}
        {draft && editor && (
          <div class="sched-editor" style={{ top: `${editorTop}px` }} onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
            {editor}
          </div>
        )}

        {isToday && nowMin >= from && nowMin <= to && (
          <div class="sched-now" style={{ top: `${y(nowMin)}px` }}>
            <span>{fromMin(nowMin)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
