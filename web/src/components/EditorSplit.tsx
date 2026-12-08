import { useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

const clamp = (n: number) => Math.max(20, Math.min(80, n));

/**
 * 左右か上下に2つのエディターグループを並べ、境目のドラッグで大きさを変える（ダブルクリックで半分ずつ）。
 * only を指定すると、そのグループだけを全体に出す（もう一方は隠すが、中身は持ち続ける）。
 */
export function EditorSplit({ left, right, ratio, onRatio, dir = "row", only = null }: {
  left: ComponentChildren; right?: ComponentChildren; ratio: number; onRatio: (ratio: number) => void;
  dir?: "row" | "col";
  only?: 0 | 1 | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const one = right ? only : null;
  const hide = { display: "none" };
  const back = dir === "row" ? "ArrowLeft" : "ArrowUp";
  const fwd = dir === "row" ? "ArrowRight" : "ArrowDown";
  return (
    <div ref={host} class={`editor-split split-${dir}${dragging ? " dragging" : ""}`}>
      <div class="editor-slot" style={one === 1 ? hide : right && one === null ? { flex: `${ratio} 1 0` } : undefined}>{left}</div>
      {right && (
        <>
          {one === null && <div class="editor-grip" role="separator" tabIndex={0} aria-label="分割の大きさ"
            aria-orientation={dir === "row" ? "vertical" : "horizontal"}
            aria-valuemin={20} aria-valuemax={80} aria-valuenow={ratio}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); }}
            onLostPointerCapture={() => setDragging(false)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const b = host.current!.getBoundingClientRect();
              onRatio(clamp(Math.round(dir === "row" ? (100 * (e.clientX - b.left)) / b.width : (100 * (e.clientY - b.top)) / b.height)));
            }}
            onDblClick={() => onRatio(50)}
            onKeyDown={(e) => {
              if (e.key !== back && e.key !== fwd) return;
              e.preventDefault();
              onRatio(clamp(ratio + (e.key === back ? -5 : 5)));
            }}
          />}
          <div class="editor-slot" style={one === 0 ? hide : one === 1 ? undefined : { flex: `${100 - ratio} 1 0` }}>{right}</div>
        </>
      )}
    </div>
  );
}
