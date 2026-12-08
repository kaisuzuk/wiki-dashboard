import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { groups, loadCandidates, type Candidate } from "../related";
import { ymd } from "../worklog";
import { label } from "./RightSidebar";

type Props = {
  title: string;
  related: string;
  onTitle: (v: string) => void;
  onRelated: (path: string) => void;
  /** 候補を選ばずに Enter を押したとき（関連なしで始める・入れる） */
  onSubmit: () => void;
  onEscape?: () => void;
  placeholder: string;
  /** 打った語のまま使う行の動詞（始める・入れる） */
  action: string;
  disabled?: boolean;
  class?: string;
  autoFocus?: boolean;
};

/** 一致した文字を青の太字にする */
function marked(text: string, marks: number[]) {
  if (!marks.length) return text;
  const set = new Set(marks);
  const out = [];
  let buf = "";
  let on = false;
  for (let i = 0; i <= text.length; i++) {
    const hit = set.has(i);
    if (i === text.length || hit !== on) {
      if (buf) out.push(on ? <b key={i}>{buf}</b> : buf);
      buf = "";
      on = hit;
    }
    if (i < text.length) buf += text[i];
  }
  return out;
}

/**
 * 作業名の欄。打つとタスクと案件の候補を欄のすぐ下に重ねて出し、選ぶと作業名と関連が入る。
 * 空のときは今日やると最近記録したもの。関連は欄の下の札で出し、× で外す。
 */
export function RelatedInput(p: Props) {
  const [all, setAll] = useState<{ all: Candidate[]; today: Candidate[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(-1);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const list = useMemo(() => (all ? groups(all, p.title, ymd(new Date())) : []), [all, p.title]);
  const flat = list.flatMap((g) => g.items);
  const query = p.title.trim();
  // 打った語のまま関連なしで使う行（候補の最後）
  const freeRow = query ? flat.length : -1;
  const rows = flat.length + (query ? 1 : 0);

  const show = () => {
    loadCandidates().then(setAll, () => setAll({ all: [], today: [] }));
    setOpen(true);
  };

  useEffect(() => setSel(query ? 0 : -1), [p.title]);
  useEffect(() => {
    if (p.autoFocus) input.current?.focus();
  }, []);

  // 候補は欄の位置に合わせて重ねる（枠の大きさは変えない）
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => input.current && setRect(input.current.getBoundingClientRect());
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => (window.removeEventListener("resize", place), window.removeEventListener("scroll", place, true));
  }, [open]);

  useEffect(() => {
    pop.current?.querySelector(".rp-row.on")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const pick = (c: Candidate) => {
    p.onTitle(c.title);
    p.onRelated(c.path);
    setOpen(false);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      if (!rows) return;
      const d = e.key === "ArrowDown" ? 1 : -1;
      setSel((s) => (s < 0 ? (d > 0 ? 0 : rows - 1) : (s + d + rows) % rows));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && sel >= 0 && sel < flat.length) return pick(flat[sel]);
      setOpen(false);
      p.onSubmit();
    } else if (e.key === "Escape") {
      if (open) {
        e.stopPropagation();
        setOpen(false);
      } else p.onEscape?.();
    }
  };

  const chosen = p.related ? all?.all.find((c) => c.path === p.related) : undefined;
  const chip = p.related ? `${chosen ? (chosen.kind === "task" ? "タスク" : "案件") + "：" + chosen.title : label(p.related)}` : "";
  useEffect(() => {
    if (p.related && !all) loadCandidates().then(setAll, () => undefined);
  }, [p.related]);

  return (
    <div class={`rp${p.class ? " " + p.class : ""}`}>
      <input
        ref={input}
        placeholder={p.placeholder}
        value={p.title}
        disabled={p.disabled}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onInput={(e) => (p.onTitle(e.currentTarget.value), open || show())}
        onKeyDown={onKey}
      />
      {p.related && (
        <span class="rp-chip" title={p.related}>
          関連 <span class="rp-chip-text">{chip}</span>
          <button type="button" title="関連を外す" onMouseDown={(e) => e.preventDefault()} onClick={() => p.onRelated("")}>
            ×
          </button>
        </span>
      )}
      {open && rect && rows > 0 && (
        <div ref={pop} class="rp-pop" style={{ left: `${rect.left}px`, top: `${rect.bottom + 4}px`, width: `${Math.max(rect.width, 240)}px` }} onMouseDown={(e) => e.preventDefault()}>
          {list.map((g) => (
            <Fragment key={g.label}>
              {g.label && <div class="rp-sec">{g.label}</div>}
              {g.items.map((c) => {
                const i = flat.indexOf(c);
                return (
                  <div class={`rp-row${i === sel ? " on" : ""}`} key={c.path} onMouseEnter={() => setSel(i)} onClick={() => pick(c)} title={c.path}>
                    <span class="rp-kind">{c.kind === "task" ? "タスク" : "案件"}</span>
                    <span class="rp-title">{marked(c.title, c.marks)}</span>
                    <span class="rp-note">{c.note}</span>
                  </div>
                );
              })}
            </Fragment>
          ))}
          {query && (
            <div
              class={`rp-row rp-free${sel === freeRow ? " on" : ""}`}
              onMouseEnter={() => setSel(freeRow)}
              onClick={() => (setOpen(false), p.onSubmit())}
            >
              <span class="rp-title">{p.related ? `「${query}」で${p.action}` : `「${query}」を関連なしで${p.action}`}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
