import { useState } from "preact/hooks";
import { useHomeData } from "../homeData";
import { startWork } from "../recordWork";

/** 次の一手（ホームと同じ選び方）と、先に片づけるの件数。件数を押すとホームを出す */
export function NextUpRow({ onOpen, onHome }: { onOpen: (path: string) => void; onHome: () => void }) {
  const { files, t, next } = useHomeData();
  const [pick, setPick] = useState(0);
  if (!files) return null;
  const l = next.length ? next[pick % next.length] : null;
  const n = t.attention.length;
  return (
    <section class="np-sec np-next">
      <div class="np-head">
        次の一手
        <span class="fill" />
        {next.length > 1 && (
          <button class="link-btn" onClick={() => setPick((pick + 1) % next.length)}>
            ほかを選ぶ ›
          </button>
        )}
        <button class={`link-btn${n ? " warn" : ""}`} onClick={onHome}>
          先に片づける {n}件
        </button>
      </div>
      {l ? (
        <div class="np-row">
          <button class="np-title np-link" title={l.note} onClick={() => onOpen(l.item.path)}>
            {l.item.title}
          </button>
          {l.right && <span class={`np-time${l.level === "late" ? " late" : ""}`}>{l.right}</span>}
          <button class="btn small" title="作業を始める" onClick={() => (setPick(0), startWork(l.item.title, l.item.path).catch(() => false))}>
            ▶
          </button>
        </div>
      ) : (
        <div class="np-row np-none">今日やるタスクはありません</div>
      )}
    </section>
  );
}
