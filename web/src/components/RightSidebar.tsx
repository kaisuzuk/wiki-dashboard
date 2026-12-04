import { useEffect, useState } from "preact/hooks";

type Props = { onClose: () => void };

const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

/** 今日の時間。M2 で作業記録と予定・実績を載せる。 */
export function RightSidebar({ onClose }: Props) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const date = now.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
  const nowHour = now.getHours() + now.getMinutes() / 60;

  return (
    <aside class="right">
      <div class="right-head">
        <span class="pane-title">{date}</span>
        <button class="icon-btn" title="閉じる" onClick={onClose}>
          ×
        </button>
      </div>
      <div class="timeline">
        {HOURS.map((h) => (
          <div class="tl-hour" key={h}>
            <span class="tl-label">{h}:00</span>
            <span class="tl-line" />
          </div>
        ))}
        {nowHour >= HOURS[0] && nowHour <= HOURS[HOURS.length - 1] + 1 && (
          <div class="tl-now" style={{ top: `${(nowHour - HOURS[0]) * 36}px` }}>
            <span>{now.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}</span>
          </div>
        )}
      </div>
    </aside>
  );
}
