import type { ComponentChildren } from "preact";

const SIDE_MIN = 220;

/** 右のパネルの枠。左の縁をドラッグで幅を変える（中身で幅は変わらない） */
export function SidePane({ width, onWidth, children }: { width: number; onWidth: (w: number | undefined) => void; children: ComponentChildren }) {
  const drag = (e: PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const move = (ev: PointerEvent) => onWidth(Math.round(Math.max(SIDE_MIN, Math.min(window.innerWidth * 0.6, width + startX - ev.clientX))));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing-x");
    };
    document.body.classList.add("resizing-x");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div class="side-pane" style={{ width: `${width}px` }}>
      <div class="side-grip" onPointerDown={drag} onDblClick={() => onWidth(undefined)} title="ドラッグで幅を変える（ダブルクリックで元の幅）" />
      {children}
    </div>
  );
}

