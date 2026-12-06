import { useEffect, useState } from "preact/hooks";
import { baseName, sessionApi, type Child, type DiffSpec, type RepoChanges, type RepoCommit, type RepoHistory, type RepoTurn } from "../api";
import { events } from "../events";
import { FileRow, when, type GitView } from "./GitPanel";

/** 子セッションのリポジトリで、この作業で変わったファイル。AI の応答の始まりと終わり、30秒ごとに読み直す。 */
export function useRepoChanges(child: Child | null): RepoChanges | null {
  const [data, setData] = useState<RepoChanges | null>(null);
  useEffect(() => {
    setData(null);
    if (!child) return;
    const load = () => sessionApi.changes(child.id).then(setData, () => undefined);
    load();
    const off = events.on((ev) => {
      if (ev.type === "repo" && ev.session === child.id) load();
    });
    const t = setInterval(load, 30000); // AI の外で変わったものも拾う
    return () => (off(), clearInterval(t));
  }, [child?.id]);
  return data;
}

/** 子の応答が終わるたびに呼ぶ */
function useRepoEvents(child: Child, load: () => void, deps: unknown[]) {
  useEffect(() => {
    load();
    return events.on((ev) => {
      if (ev.type === "repo" && ev.session === child.id) load();
    });
  }, [child.id, ...deps]);
}

export const REPO_VIEWS: { key: GitView; label: string }[] = [
  { key: "changes", label: "変更" },
  { key: "claude", label: "AI" },
  { key: "history", label: "履歴" },
];

const Stat = ({ a, d }: { a: number; d: number }) => (
  <span class="g-stat">
    <span class="add">＋{a}</span> <span class="del">−{d}</span>
  </span>
);

/** 子の左「変更と履歴」：Wiki 側と同じ形で、変更（この作業）・AI（応答ごと）・履歴（コミット）。リポジトリは読むだけ。 */
export function RepoGitPanel({ child, data, activePath, view, onView, onDiff }: {
  child: Child; data: RepoChanges | null; activePath: string | null; view: GitView; onView: (v: GitView) => void; onDiff: (spec: DiffSpec) => void;
}) {
  const cur = REPO_VIEWS.some((v) => v.key === view) ? view : "changes";
  const [turns, setTurns] = useState<{ turns: RepoTurn[]; active: number } | null>(null);
  const [commits, setCommits] = useState<RepoCommit[] | null>(null);
  const [onlyFile, setOnlyFile] = useState(true);
  const file = activePath && !activePath.startsWith("diff:") ? activePath : null;
  const historyPath = onlyFile && file ? file : undefined;
  useRepoEvents(
    child,
    () => {
      if (cur === "claude") sessionApi.turns(child.id).then(setTurns, () => undefined);
      if (cur === "history") sessionApi.log(child.id, historyPath).then(setCommits, () => undefined);
    },
    [cur, historyPath],
  );
  const list = data?.changes ?? [];

  const body = () => {
    if (data && !data.git) return <div class="g-none">このリポジトリは Git で管理されていないため、変更と履歴を出せません。</div>;
    if (cur === "changes")
      return (
        <div class="g-list">
          <div class="g-sec" title={data?.since === "start" ? "作業を始めたときの状態と今を比べます（AI のコミットも含む）" : "最後のコミットと今を比べます"}>
            {data?.since === "start" ? "作業を始めてからの変更" : "最後のコミットからの変更"} <span class="g-num">{list.length}</span>
          </div>
          {!data && <div class="g-none">読み込み中…</div>}
          {data && list.length === 0 && <div class="g-none">ありません</div>}
          {list.map((r) => (
            <FileRow key={r.path} path={r.path} kind={r.kind} extra={<Stat a={r.added} d={r.removed} />} onOpen={() => onDiff({ kind: "repo", path: r.path, session: child.id })} />
          ))}
        </div>
      );
    if (cur === "claude")
      return (
        <div class="g-list">
          {turns && turns.active > 0 && <div class="g-live">AI が応答中…（終わると編集したファイルがここに出ます）</div>}
          {turns && turns.turns.length === 0 && <div class="g-none">まだありません。この作業の AI が、応答ごとに編集したファイルをここに残します。</div>}
          {turns?.turns.map((t) => (
            <div class="g-turn" key={t.id}>
              <div class="g-turn-head" title={t.prompt}>
                <span class="g-time">{when(t.at)}</span>
                <span class="sess-agent g-agent">{t.agent === "copilot" ? "Copilot" : "Claude"}</span>
                <span class="g-prompt">{t.prompt || "（指示なし）"}</span>
              </div>
              {t.files.map((f) => (
                <FileRow
                  key={f.path}
                  path={f.path}
                  kind={f.kind}
                  extra={<Stat a={f.added} d={f.removed} />}
                  onOpen={() => onDiff({ kind: "repo", path: f.path, session: child.id, from: "turn", id: t.id, prompt: t.prompt, at: t.at })}
                />
              ))}
            </div>
          ))}
        </div>
      );
    return (
      <>
        {file && (
          <div class="g-scope">
            <label title={file}>
              <input type="checkbox" checked={onlyFile} onChange={(e) => setOnlyFile((e.target as HTMLInputElement).checked)} />
              開いているファイルだけ（{baseName(file)}）
            </label>
          </div>
        )}
        <div class="g-list">
          {commits && commits.length === 0 && <div class="g-none">コミットはありません。</div>}
          {commits?.map((c) => (
            <div class="g-turn" key={c.sha}>
              <div class="g-turn-head" title={c.message}>
                <span class="g-time">{when(c.at)}</span>
                <span class="g-prompt">{c.message}</span>
              </div>
              {(historyPath ? c.files.filter((f) => f.path === historyPath) : c.files).map((f) => (
                <FileRow
                  key={f.path}
                  path={f.path}
                  kind={f.kind}
                  extra={<Stat a={f.added} d={f.removed} />}
                  onOpen={() => onDiff({ kind: "repo", path: f.path, session: child.id, from: "commit", id: c.sha, message: c.message, at: c.at })}
                />
              ))}
            </div>
          ))}
        </div>
      </>
    );
  };

  return (
    <div class="explorer git-panel">
      <div class="pane-title">変更と履歴</div>
      <div class="seg g-views">
        {REPO_VIEWS.map((v) => (
          <button key={v.key} class={`seg-btn${cur === v.key ? " on" : ""}`} onClick={() => onView(v.key)}>
            {v.label}
            {v.key === "changes" && list.length > 0 ? ` ${list.length}` : ""}
          </button>
        ))}
      </div>
      {body()}
    </div>
  );
}

/** 子のエクスプローラーの下：開いているファイルの履歴（この作業の変更・AI の編集・コミット）を新しい順に。 */
export function RepoFileHistory({ child, path, onDiff, active }: { child: Child; path: string; onDiff: (spec: DiffSpec) => void; active: string | null }) {
  const [hist, setHist] = useState<RepoHistory | null>(null);
  useRepoEvents(child, () => sessionApi.history(child.id, path).then(setHist, () => setHist(null)), [path]);
  const tab = active?.startsWith("diff:") ? active.slice(5) : null;

  const row = (spec: DiffSpec, title: string, sub: string, a: number, d: number, tip?: string) => (
    <button key={JSON.stringify(spec)} class={`fh-row${tab === JSON.stringify(spec) ? " on" : ""}`} title={tip ?? title} onClick={() => onDiff(spec)}>
      <span class="fh-main">
        <span class="fh-title">{title}</span>
        <span class="fh-sub">{sub}</span>
      </span>
      <span class="fh-stat">
        <span class="add">+{a}</span> <span class="del">−{d}</span>
      </span>
    </button>
  );

  const items = [];
  if (hist?.start)
    items.push(
      row({ kind: "repo", path, session: child.id }, "この作業の変更", hist.since === "start" ? "作業を始めたときとの差" : "最後のコミットとの差", hist.start.added, hist.start.removed),
    );
  for (const e of hist?.entries ?? []) {
    if (e.type === "turn")
      items.push(row({ kind: "repo", path, session: child.id, from: "turn", id: e.id, prompt: e.prompt, at: e.at }, `${e.agent === "copilot" ? "Copilot" : "Claude"} の編集`, when(e.end ?? e.at), e.added, e.removed, e.prompt));
    else items.push(row({ kind: "repo", path, session: child.id, from: "commit", id: e.sha, message: e.message, at: e.at }, `コミット「${e.message}」`, when(e.at), e.added, e.removed, e.message));
  }

  return (
    <div class="fh">
      <div class="fh-head" title={path}>
        ファイル履歴：{baseName(path)}
      </div>
      <div class="fh-list">{items.length ? items : <div class="g-none">まだ履歴はありません</div>}</div>
    </div>
  );
}
