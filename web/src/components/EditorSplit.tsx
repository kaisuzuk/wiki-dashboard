import { useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";

const clamp = (n: number) => Math.max(20, Math.min(80, n));

/** 左右のエディターグループを並べ、境目のドラッグで幅を変える（ダブルクリックで半分ずつ） */
export function EditorSplit({ left, right, ratio, onRatio, wide = false }: {
  left: ComponentChildren; right?: ComponentChildren; ratio: number; onRatio: (ratio: number) => void;
  /** 右だけを全幅で出す（左は隠すが、中身は持ち続ける） */
  wide?: boolean;
}) {
  const full = wide && !!right;
  const host = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div ref={host} class={`editor-split${dragging ? " dragging" : ""}`}>
      <div class="editor-slot" style={full ? { display: "none" } : right ? { flex: `${ratio} 1 0` } : undefined}>{left}</div>
      {right && (
        <>
          {!full && <div class="editor-grip" role="separator" tabIndex={0} aria-label="分割幅" aria-orientation="vertical"
            aria-valuemin={20} aria-valuemax={80} aria-valuenow={ratio}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); }}
            onLostPointerCapture={() => setDragging(false)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const bounds = host.current!.getBoundingClientRect();
              onRatio(clamp(Math.round(100 * (e.clientX - bounds.left) / bounds.width)));
            }}
            onDblClick={() => onRatio(50)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              onRatio(clamp(ratio + (e.key === "ArrowLeft" ? -5 : 5)));
            }}
          />}
          <div class="editor-slot" style={{ flex: `${100 - ratio} 1 0` }}>{right}</div>
        </>
      )}
    </div>
  );
}
