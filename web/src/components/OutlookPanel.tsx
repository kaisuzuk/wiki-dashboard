import { autoFocus } from "../focus";
import { useEffect, useState } from "preact/hooks";
import { api, type OutlookStatus } from "../api";
import { events } from "../events";
import { toMin, type PlanItem } from "../worklog";

const at = (sec: number) => new Date(sec * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

/** Outlook の接続状態（右サイドバーで1つだけ読む） */
export function useOutlook(): [OutlookStatus | null, (s: OutlookStatus) => void] {
  const [st, setSt] = useState<OutlookStatus | null>(null);
  useEffect(() => {
    api.outlook().then(setSt, () => undefined);
    return events.on((ev) => {
      if (ev.type === "outlook") setSt((s) => ({ ...ev, demo: s?.demo }));
    });
  }, []);
  return [st, setSt];
}

const left = (m: number) => (m >= 60 ? `あと${Math.floor(m / 60)}時間${m % 60}分` : `あと${m}分`);

/** このあとの会議：今の会議と、これから始まる予定（3件まで） */
export function Meetings({ plan, now, st }: { plan: PlanItem[]; now: Date; st: OutlookStatus | null }) {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = plan.filter((p) => toMin(p.start) > nowMin || (p.end !== null && toMin(p.start) <= nowMin && nowMin < toMin(p.end))).slice(0, 3);
  return (
    <section class="np-sec">
      <div class="np-head">このあとの会議</div>
      {items.length === 0 && <div class="np-none">今日はこのあとの予定はありません</div>}
      {items.map((p, i) => {
        const m = toMin(p.start) - nowMin;
        const teams = st?.events.find((e) => e.start === p.start && e.title === p.title)?.teams;
        return (
          <div class={`np-row${i === 0 ? " first" : ""}`} key={`${p.start} ${p.title}`}>
            <span class="np-time">{p.start}</span>
            <span class="np-title" title={p.title}>
              {p.title}
            </span>
            {i === 0 && <span class={`np-left${m <= 10 ? " soon" : ""}`}>{m <= 0 ? "会議中" : left(m)}</span>}
            {teams && (
              <a class="btn small pri" href={teams} target="_blank" rel="noopener noreferrer">
                Teams
              </a>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Outlook の予定の取り込み。トークンはサーバーのメモリにだけ置く。 */
export function OutlookPanel({ st, setSt }: { st: OutlookStatus | null; setSt: (s: OutlookStatus) => void }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (f: () => Promise<OutlookStatus>) => {
    setBusy(true);
    try {
      setSt(await f());
      setToken("");
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="ol">
      <div class="ol-status">
        <span class={`ol-dot${st?.connected ? " ok" : st?.expired ? " ng" : ""}`} />
        {st?.connected ? (
          <>
            <span class="ol-text" title={st.fetchedAt ? `${at(st.fetchedAt)} に取り込み` : undefined}>Outlook{st.demo ? "（デモ）" : ""}：{st.fetchedAt ? `${at(st.fetchedAt)} に取り込み` : "まだ取り込めていません"}</span>
            <span class="fill" />
            <button class="link-btn" disabled={busy} onClick={() => run(api.outlookRefresh)}>
              取り込む
            </button>
            <button class="link-btn" disabled={busy} onClick={() => run(api.outlookClear)}>
              切断
            </button>
          </>
        ) : (
          <>
            <span class="ol-text">{st?.expired ? "Outlook：トークンの期限切れ" : "Outlook：未接続"}</span>
            <span class="fill" />
            {st?.demo ? (
              <button class="link-btn" disabled={busy} onClick={() => run(() => api.outlookToken("demo"))}>
                デモの予定を取り込む
              </button>
            ) : (
              <button class="link-btn" onClick={() => setOpen(!open)}>
                {st?.expired ? "貼り直す" : "トークンを貼る"}
              </button>
            )}
          </>
        )}
      </div>
      {st?.error && <div class="rec-error">{st.error}</div>}
      {open && !st?.demo && (
        <form
          class="ol-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) run(() => api.outlookToken(token));
          }}
        >
          <input type="password" autoComplete="off" placeholder="アクセストークンを貼る" value={token} onInput={(e) => setToken(e.currentTarget.value)} ref={autoFocus} />
          <button type="submit" class="btn small pri" disabled={busy || !token.trim()}>
            接続
          </button>
        </form>
      )}
    </section>
  );
}
