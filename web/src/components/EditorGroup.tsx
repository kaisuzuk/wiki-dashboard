import { useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { Group } from "../groups";
import { FindBar } from "./FindBar";

export type TabDrag = { id: string; from: Group };

type Props = {
  g: Group;
  split: boolean;
  focused: boolean;
  /** 決まったタブ（左のグループだけ。Wiki はホーム、子セッションは概要） */
  home?: { id: string; label: string };
  tabs: string[];
  active: string;
  label: (tab: string) => ComponentChildren;
  drag: TabDrag | null;
  onDrag: (drag: TabDrag | null) => void;
  onShow: (tab: string) => void;
  onClose: (tab: string) => void;
  onFocus: () => void;
  onSplit: () => void;
  /** タブをこのグループのタブの段（index の位置）に落とした */
  onDropTabs: (drag: TabDrag, index: number) => void;
  /** タブを編集領域に落とした：split は右に分割、move はこのグループへ移す */
  onDropBody: (drag: TabDrag, how: "split" | "move") => void;
  actions?: ComponentChildren;
  /** ファイル内の検索の欄（Ctrl/⌘+F・H） */
  find?: { replace: boolean; stamp: number } | null;
  onFindClose?: () => void;
  children: ComponentChildren;
};

const SPLIT_ICON = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" />
    <path d="M8 2.5v11" stroke="currentColor" stroke-width="1.3" />
  </svg>
);

/** エディターグループ：タブの段と、表示しているタブの中身 */
export function EditorGroup(p: Props) {
  const strip = useRef<HTMLElement>(null);
  const [overTabs, setOverTabs] = useState(false);
  const [zone, setZone] = useState<"split" | "move" | null>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);

  /** タブの段のどこに入るか（マウスの位置より右にある最初のタブの前） */
  const indexAt = (x: number) => {
    const els = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])];
    const i = els.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    return i < 0 ? els.length : i;
  };

  const zoneAt = (e: DragEvent): "split" | "move" | null => {
    if (!p.drag) return null;
    if (p.split) return p.drag.from === p.g ? null : "move";
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientX > r.left + r.width / 2 ? "split" : null;
  };

  const homeOn = p.home && p.active === p.home.id;
  const canSplit = !!p.active && !homeOn;

  return (
    <div class={`editor-group${p.focused && p.split ? " focused" : ""}`} data-group={p.g} onPointerDownCapture={p.onFocus}>
      <div class="editor-heading">
        <nav ref={strip} class={`tabs editor-tabs${overTabs ? " drop" : ""}`} aria-label={p.g === 0 ? "エディタのタブ" : "右のエディタのタブ"}
          onDragOver={(e) => {
            if (!p.drag) return;
            e.preventDefault();
            setOverTabs(true);
          }}
          onDragLeave={(e) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOverTabs(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setOverTabs(false);
            if (p.drag) p.onDropTabs(p.drag, indexAt(e.clientX));
          }}>
          {p.home && (
            <button class={`tab${homeOn ? " on" : ""}`} onClick={() => p.onShow(p.home!.id)}>
              {p.home.label}
            </button>
          )}
          {p.tabs.map((t) => (
            <span class={`tab${p.active === t ? " on" : ""}${p.drag?.id === t && p.drag.from === p.g ? " dragging" : ""}`} key={t} title={t} data-tab={t}
              draggable
              onDragStart={(e) => {
                e.dataTransfer?.setData("application/x-wikidash-tab", t);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                // 描き直しでドラッグが止まらないように、次の回で印を出す
                setTimeout(() => p.onDrag({ id: t, from: p.g }), 0);
              }}
              onDragEnd={() => p.onDrag(null)}
              onAuxClick={(e) => {
                if (e.button === 1) p.onClose(t);
              }}>
              <button class="tab-label" onClick={() => p.onShow(t)}>
                {p.label(t)}
              </button>
              <button class="tab-close" title="閉じる" onClick={() => p.onClose(t)}>
                ×
              </button>
            </span>
          ))}
        </nav>
        <div class="editor-actions">
          <button class="btn small icon" title="右に分割（Ctrl/⌘+\）" aria-label="右に分割" disabled={!canSplit} onClick={p.onSplit}>
            {SPLIT_ICON}
          </button>
          {p.actions}
        </div>
      </div>
      <div class="editor-body">
        <div class="main" ref={setBody}>{p.children}</div>
        {p.find && body && <FindBar key={p.active} host={body} replace={p.find.replace} stamp={p.find.stamp} onClose={() => p.onFindClose?.()} />}
        {p.drag && (
          <div class="group-drop"
            onDragOver={(e) => {
              const z = zoneAt(e);
              if (!z) return setZone(null);
              e.preventDefault();
              setZone(z);
            }}
            onDragLeave={() => setZone(null)}
            onDrop={(e) => {
              e.preventDefault();
              const z = zoneAt(e);
              setZone(null);
              if (z && p.drag) p.onDropBody(p.drag, z);
            }}>
            {zone && <div class={`group-drop-zone ${zone}`} />}
          </div>
        )}
      </div>
    </div>
  );
}
