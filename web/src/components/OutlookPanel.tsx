import { useEffect, useState } from "preact/hooks";
import { api, type OutlookStatus } from "../api";
import { events } from "../events";
import { toMin, type PlanItem } from "../worklog";

type Props = { plan: PlanItem[]; now: Date };

const at = (sec: number) => new Date(sec * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

/** 次の会議と、Outlook の予定の取り込み。トークンはサーバーのメモリにだけ置く。 */
export function OutlookPanel({ plan, now }: Props) {
  const [st, setSt] = useState<OutlookStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.outlook().then(setSt, () => undefined);
    return events.on((ev) => {
      if (ev.type === "outlook") setSt((s) => ({ ...ev, demo: s?.demo }));
    });
  }, []);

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

  // 次の会議：今の会議か、これから始まる最初の予定
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const next = plan.find((p) => toMin(p.start) > nowMin || (p.end !== null && toMin(p.start) <= nowMin && nowMin < toMin(p.end)));
  const teams = next && st?.events.find((e) => e.start === next.start && e.title === next.title)?.teams;
  const left = next ? toMin(next.start) - nowMin : 0;

  return (
    <section class="ol">
      {next ? (
        <div class={`ol-next${left <= 10 ? " soon" : ""}`}>
          <span class="ol-next-label">{left <= 0 ? "会議中" : "次の会議"}</span>
          <span class="ol-next-time">{next.start}</span>
          <span class="ol-next-title" title={next.title}>
            {next.title}
          </span>
          <span class="ol-next-left">{left > 0 ? (left >= 60 ? `あと${Math.floor(left / 60)}時間${left % 60}分` : `あと${left}分`) : ""}</span>
          {teams && (
            <a class="btn small pri" href={teams} target="_blank" rel="noopener noreferrer">
              Teams
            </a>
          )}
        </div>
      ) : (
        <div class="ol-next none">今日はこのあとの予定はありません</div>
      )}

      <div class="ol-status">
        <span class={`ol-dot${st?.connected ? " ok" : st?.expired ? " ng" : ""}`} />
        {st?.connected ? (
          <>
            <span>Outlook{st.demo ? "（デモ）" : ""}：{st.fetchedAt ? `${at(st.fetchedAt)} に取り込み` : "まだ取り込めていません"}</span>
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
            <span>{st?.expired ? "Outlook：トークンの期限切れ" : "Outlook：未接続"}</span>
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
          <input type="password" autoComplete="off" placeholder="アクセストークンを貼る" value={token} onInput={(e) => setToken(e.currentTarget.value)} autoFocus />
          <button type="submit" class="btn small pri" disabled={busy || !token.trim()}>
            接続
          </button>
          <p class="ol-help">トークンはサーバーのメモリにだけ置き、ファイルには書きません。再起動したら貼り直してください。</p>
        </form>
      )}
    </section>
  );
}
