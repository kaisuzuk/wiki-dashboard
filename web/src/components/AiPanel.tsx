import { useEffect, useState } from "preact/hooks";
import { aiApi, api, baseName, type AiItem } from "../api";
import { elapsed, STATE_LABEL, useAi } from "../ai";
import { events } from "../events";
import { dailyPath, parseLog } from "../worklog";

type Props = {
  current: string; // 今のセッション（wiki か子の id）
  onClose: () => void;
  onOpen: (session: string, term: string) => void; // そのセッションに切り替えて、その AI のターミナルを開く
  onOpenFile: (path: string) => void;
};

type Small = { key: string; label: string; sub: string; path: string };

const QUICK = [
  { label: "今していること", text: "いま何をしているか、どこまで進んだかを短く教えてください。" },
  { label: "このあと", text: "このあと何をする予定か、残りの手順を短く教えてください。" },
];

/** 待ち時間にできる小作業（F-16）：今日の作業記録で進捗が未記入のもの、動いている AI の関連タスクの未完了の項目と残課題 */
function useSmallTasks(items: AiItem[]): Small[] {
  const [list, setList] = useState<Small[]>([]);
  const busy = items.filter((i) => i.state === "running" || i.state === "waiting");
  const related = [...new Set(busy.map((i) => i.related).filter((x): x is string => !!x))];
  const key = related.join("|") + (busy.length ? "1" : "0");
  useEffect(() => {
    if (!busy.length) {
      setList([]);
      return;
    }
    const load = async () => {
      const out: Small[] = [];
      const daily = dailyPath(new Date());
      const d = await api.readOrNull(daily).catch(() => null);
      for (const b of d ? parseLog(d.text) : []) {
        if (b.end && (!b.progress || b.progress === "未記入"))
          out.push({ key: `d:${b.line}`, label: `進捗を書く：${b.title}`, sub: `${b.start}〜${b.end} の作業記録`, path: daily });
      }
      for (const path of related) {
        const note = await api.readOrNull(path).catch(() => null);
        if (!note) continue;
        const name = baseName(path).replace(/\.md$/, "");
        let inRemain = false;
        for (const line of note.text.split("\n")) {
          if (/^#{2,3}\s/.test(line)) inRemain = /残課題|やること|TODO/i.test(line);
          const box = line.match(/^\s*[-*] \[ \]\s+(.+)/);
          const item = box?.[1] ?? (inRemain ? line.match(/^\s*[-*]\s+(.+)/)?.[1] : undefined);
          if (item) out.push({ key: `${path}:${item}`, label: item, sub: name, path });
        }
      }
      setList(out.slice(0, 6));
    };
    load();
    return events.on((ev) => ev.type === "files" && load());
  }, [key]);
  return list;
}

function Todos({ item }: { item: AiItem }) {
  if (!item.todos.length) return null;
  const done = item.todos.filter((t) => t.status === "completed").length;
  return (
    <div class="ai-todos">
      <div class="ai-progress" title={`ToDo ${done}/${item.todos.length} 完了`}>
        <span class="ai-bar">
          <span style={{ width: `${(done / item.todos.length) * 100}%` }} />
        </span>
        <span class="ai-count">
          {done}/{item.todos.length}
        </span>
      </div>
      <ul>
        {item.todos.map((t) => (
          <li key={t.id} class={`ai-todo ${t.status}`} title={t.content}>
            <span class="ai-mark">{t.status === "completed" ? "✓" : t.status === "in_progress" ? "▶" : "○"}</span>
            {t.status === "in_progress" && t.active ? t.active : t.content}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Ask({ item }: { item: AiItem }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 4000);
    return () => clearTimeout(t);
  }, [msg]);
  const send = (t: string) =>
    aiApi.ask(item.term, t).then(
      () => (setText(""), setMsg(item.state === "running" ? "送りました（いまの作業のあとに答えます）" : "送りました")),
      () => setMsg("送れませんでした（AI が起動していません）"),
    );
  if (!item.running) return null;
  return (
    <div class="ai-ask">
      <div class="ai-quick">
        {QUICK.map((q) => (
          <button key={q.label} class="btn small" onClick={() => send(q.text)} title={q.text}>
            {q.label}
          </button>
        ))}
      </div>
      <form onSubmit={(e) => (e.preventDefault(), text.trim() && send(text.trim()))}>
        <input value={text} placeholder={`${item.agent} に聞く・頼む（Enter で送る）`} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
      </form>
      {msg && <div class="ai-msg">{msg}</div>}
    </div>
  );
}

/** 右の「AI の作業」パネル（F-15〜F-17）。今日の時間と並べて開ける。 */
export function AiPanel({ current, onClose, onOpen, onOpenFile }: Props) {
  const items = useAi();
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [perm, setPerm] = useState(typeof Notification === "undefined" ? "denied" : Notification.permission);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const small = useSmallTasks(items);
  const sorted = [...items].sort((a, b) => (a.session === "wiki" ? -1 : b.session === "wiki" ? 1 : 0));

  return (
    <aside class="right ai-panel">
      <div class="right-head">
        <span class="pane-title">AI の作業</span>
        <span class="fill" />
        {perm === "default" && (
          <button class="link" onClick={() => Notification.requestPermission().then(setPerm)} title="AI の応答が終わったときや、許可を待っているときに知らせます">
            通知を許可
          </button>
        )}
        <button class="link" onClick={onClose} title="閉じる">
          ×
        </button>
      </div>
      <div class="ai-list">
        {sorted.length === 0 && <div class="g-none">AI のターミナルはまだありません。</div>}
        {sorted.map((it) => {
          const expanded = it.session === current || open.has(it.term) || it.state === "waiting";
          return (
            <div key={it.term} class={`ai-card ${it.state}${it.session === current ? " current" : ""}`}>
              <button class="ai-head" onClick={() => setOpen((o) => (o.has(it.term) ? (o.delete(it.term), new Set(o)) : new Set(o).add(it.term)))}>
                <span class={`ai-dot ${it.state}`} />
                <span class="ai-title" title={it.title}>
                  {it.title}
                </span>
                <span class="sess-agent">{it.agent.replace(/ (Code|CLI)$/, "")}</span>
                <span class="fill" />
                <span class={`ai-state ${it.state}`}>
                  {STATE_LABEL[it.state]}
                  {it.state === "running" || it.state === "waiting" ? ` ${elapsed(it.since, now)}` : ""}
                </span>
              </button>
              {it.state === "waiting" && it.notice && <div class="ai-notice">{it.notice}</div>}
              {expanded && (
                <div class="ai-body">
                  {it.prompt && (
                    <div class="ai-line" title={it.prompt}>
                      <span class="ai-k">指示</span>
                      {it.prompt}
                    </div>
                  )}
                  {it.state === "running" && it.tool && (
                    <div class="ai-line" title={it.tool}>
                      <span class="ai-k">今</span>
                      {it.tool}
                    </div>
                  )}
                  {it.state === "idle" && it.finished && <div class="ai-line muted">{elapsed(it.finished, now)}前に応答を終えました</div>}
                  <Todos item={it} />
                  <Ask item={it} />
                  {(it.session !== current || it.session === "wiki") && (
                    <button class="link ai-open" onClick={() => onOpen(it.session, it.term)}>
                      このターミナルを開く
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {small.length > 0 && (
        <div class="ai-small">
          <div class="ai-small-head" title="AI が作業しているあいだに、同じタスクでできること">
            待ち時間にできること
          </div>
          {small.map((s) => (
            <button key={s.key} class="ai-small-row" onClick={() => onOpenFile(s.path)} title={`${s.label}\n${s.sub}`}>
              <span class="ai-small-label">{s.label}</span>
              <span class="ai-small-sub">{s.sub}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
