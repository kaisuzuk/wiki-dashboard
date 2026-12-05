import { useEffect, useRef, useState } from "preact/hooks";
import { api, ConflictError, type CreditItem, type MirrorStatus } from "../api";
import { events } from "../events";
import { appendMemo, countMemos, MEMO_PATH, oneLine } from "../memo";
import { dailyPath, running, toMin, type LogBlock } from "../worklog";

type Props = {
  connected: boolean;
  wiki: string;
  mirror: MirrorStatus | null;
  unsaved: number;
  onUnsaved: () => void;
  onRunMirror: () => void;
  onOpen: (path: string) => void;
  onShowTime: () => void;
};

const fmtTime = (sec: number | null) => (sec ? new Date(sec * 1000).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : "");
const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** 記録中の作業：今日の Daily の作業ログから読む */
function useRunning(): { block: LogBlock | null; now: Date } {
  const [now, setNow] = useState(() => new Date());
  const [block, setBlock] = useState<LogBlock | null>(null);
  const path = dailyPath(now);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const load = () => api.readOrNull(path).then((f) => setBlock(f ? running(f.text) : null), () => undefined);
    load();
    return events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === path)) load();
    });
  }, [path]);
  return { block, now };
}

/** クレジット使用量（F-44）。取れないときは「取得不可」 */
function useCredits(): [CreditItem[], () => void] {
  const [items, setItems] = useState<CreditItem[]>([]);
  useEffect(() => {
    api.credits().then((s) => setItems(s.items), () => undefined);
    return events.on((ev) => {
      if (ev.type === "credits") setItems(ev.items);
    });
  }, []);
  const refresh = () => api.creditsRefresh().then((s) => setItems(s.items), () => undefined);
  return [items, refresh];
}

function creditTitle(c: CreditItem): string {
  if (!c.ok || !c.usage) return `${c.name}：取得不可（${c.reason ?? "未取得"}）\n押すと取り直します`;
  const u = c.usage;
  const lines = [`${c.name} のクレジット使用量`];
  if (u.percent != null) lines.push(`使用：${fmtNum(u.percent)}%`);
  if (u.used != null && u.limit != null) lines.push(`${fmtNum(u.used)} / ${fmtNum(u.limit)}${u.unit && u.unit !== "%" ? ` ${u.unit}` : ""}`);
  if (u.resets) lines.push(`リセット：${u.resets}`);
  if (c.at) lines.push(`取得：${fmtTime(c.at)}`);
  lines.push("押すと取り直します");
  return lines.join("\n");
}

function Credit({ c, onRefresh }: { c: CreditItem; onRefresh: () => void }) {
  const pct = c.ok && c.usage ? c.usage.percent : null;
  return (
    <button class="status-btn credit" onClick={onRefresh} title={creditTitle(c)}>
      <span class="credit-name">{c.name}</span>
      {pct != null ? (
        <>
          <span class="credit-meter">
            <span class={`credit-fill${pct >= 80 ? " warn" : ""}`} style={{ width: `${Math.min(100, pct)}%` }} />
          </span>
          <span class={pct >= 80 ? "credit-warn" : ""}>{fmtNum(pct)}%</span>
        </>
      ) : c.ok && c.usage?.used != null ? (
        <span>{fmtNum(c.usage.used)}{c.usage.unit ?? ""}</span>
      ) : (
        <span class="credit-na">取得不可</span>
      )}
    </button>
  );
}

/** 改善案の1行メモ（F-45）。ステータスバーの中で入力欄を開く */
function Memo({ onOpen }: { onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const load = () => api.readOrNull(MEMO_PATH).then((f) => setCount(countMemos(f?.text ?? null)), () => undefined);
    load();
    return events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === MEMO_PATH)) load();
    });
  }, []);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 4000);
    return () => clearTimeout(t);
  }, [msg]);

  const save = async () => {
    const memo = oneLine(text);
    if (!memo || busy) return;
    setBusy(true);
    try {
      for (let i = 0; i < 3; i++) {
        const cur = await api.readOrNull(MEMO_PATH);
        const next = appendMemo(cur?.text ?? null, memo, new Date());
        try {
          await api.write(MEMO_PATH, next, cur?.hash ?? null);
          setCount(countMemos(next));
          setText("");
          setOpen(false);
          setMsg({ text: "改善案に書きました" });
          return;
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
        }
      }
      throw new Error("conflict");
    } catch {
      setMsg({ text: "書き込めませんでした。もう一度試してください", warn: true });
    } finally {
      setBusy(false);
    }
  };

  if (open)
    return (
      <span class="memo-edit">
        <input
          ref={input}
          class="memo-input"
          value={text}
          maxLength={300}
          placeholder="改善案を1行で（Enter で書く・Esc で閉じる）"
          disabled={busy}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              save();
            }
            if (e.key === "Escape") setOpen(false);
          }}
        />
        <button class="status-btn pri" disabled={busy || !oneLine(text)} onClick={save}>
          書く
        </button>
        <button class="status-btn" onClick={() => setOpen(false)}>
          閉じる
        </button>
      </span>
    );

  return (
    <span class="memo">
      <button class="status-btn" onClick={() => setOpen(true)} title={`${MEMO_PATH} に1行足す`}>
        ＋ 改善案
      </button>
      {count != null && count > 0 && (
        <button class="status-btn" onClick={() => onOpen(MEMO_PATH)} title={`${MEMO_PATH} を開く`}>
          {count}件
        </button>
      )}
      {msg && <span class={msg.warn ? "memo-msg warn" : "memo-msg"}>{msg.text}</span>}
    </span>
  );
}

export function StatusBar({ connected, wiki, mirror, unsaved, onUnsaved, onRunMirror, onOpen, onShowTime }: Props) {
  const conflicts = mirror?.conflicts?.length ?? 0;
  const last = mirror?.lastSync ? new Date(mirror.lastSync * 1000).toLocaleTimeString("ja-JP") : "未実行";
  const { block, now } = useRunning();
  const [credits, refreshCredits] = useCredits();
  const elapsed = block ? Math.max(0, now.getHours() * 60 + now.getMinutes() - toMin(block.start)) : 0;
  return (
    <footer class="status">
      <span class={connected ? "ok" : "ng"}>{connected ? "● 接続中" : "● 再接続中…"}</span>
      <span>Wiki: {wiki}</span>
      {unsaved > 0 && (
        <button class="status-btn warn" onClick={onUnsaved} title="変更と履歴の「未保存」を開く">
          未保存 {unsaved}件
        </button>
      )}
      {block && (
        <button class="status-btn rec" onClick={onShowTime} title="今日の時間を開く">
          <span class="rec-dot">●</span> {block.meeting ? "会議中" : "記録中"} {block.start}〜 <span class="rec-title">{block.title}</span>（{elapsed >= 60 ? `${Math.floor(elapsed / 60)}時間${elapsed % 60}分` : `${elapsed}分`}）
        </button>
      )}
      <Memo onOpen={onOpen} />
      <span class="fill" />
      {credits.map((c) => (
        <Credit key={c.id} c={c} onRefresh={refreshCredits} />
      ))}
      {mirror?.target && (
        <button class={`status-btn${conflicts ? " warn" : ""}`} onClick={onRunMirror} title={mirror.target}>
          {conflicts ? `OneDrive：写し先に新しい変更 ${conflicts}件` : `OneDrive：${last}${mirror.pending ? "（待機中）" : ""}`}
        </button>
      )}
    </footer>
  );
}
