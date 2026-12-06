import { useEffect, useState } from "preact/hooks";
import { baseName, sessionApi, type Child, type DiffSpec, type RepoChange, type RepoChanges, type RepoCommit, type RepoHistory, type RepoTurn } from "../api";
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
  { key: "history", label: "履歴" },
];

const Stat = ({ a, d }: { a: number; d: number }) => (
  <span class="g-stat">
    <span class="add">＋{a}</span> <span class="del">−{d}</span>
  </span>
);

type RepoEntry = { key: string; at: number; title: string; commit: boolean; files: { path: string; kind: RepoChange["kind"]; added: number; removed: number; spec: DiffSpec }[] };

/** 子の左「変更と履歴」：変更（この作業で変わったファイル）と、履歴（編集とコミットを時刻順）。リポジトリは読むだけ。 */
export function RepoGitPanel({ child, data, activePath, view, onView, onDiff }: {
  child: Child; data: RepoChanges | null; activePath: string | null; view: GitView; onView: (v: GitView) => void; onDiff: (spec: DiffSpec) => void;
}) {
  const cur = view;
  const [turns, setTurns] = useState<RepoTurn[] | null>(null);
  const [commits, setCommits] = useState<RepoCommit[] | null>(null);
  const [onlyFile, setOnlyFile] = useState(true);
  const file = activePath && !activePath.startsWith("diff:") ? activePath : null;
  const historyPath = onlyFile && file ? file : undefined;
  useRepoEvents(
    child,
    () => {
      if (cur !== "history") return;
      sessionApi.turns(child.id).then((r) => setTurns(r.turns), () => undefined);
      sessionApi.log(child.id, historyPath).then(setCommits, () => undefined);
    },
    [cur, historyPath],
  );
  const list = data?.changes ?? [];

  const body = () => {
    if (data && !data.git) return <div class="g-none">Git で管理されていないリポジトリです</div>;
    if (cur === "changes")
      return (
        <div class="g-list">
          {!data && <div class="g-none">読み込み中…</div>}
          {data && list.length === 0 && <div class="g-none">ありません</div>}
          {list.map((r) => (
            <FileRow key={r.path} path={r.path} kind={r.kind} extra={<Stat a={r.added} d={r.removed} />} onOpen={() => onDiff({ kind: "repo", path: r.path, session: child.id })} />
          ))}
        </div>
      );
    const keep = (p: string) => !historyPath || p === historyPath;
    const entries: RepoEntry[] = [];
    for (const t of turns ?? []) {
      const files = t.files.filter((f) => keep(f.path)).map((f) => ({ ...f, spec: { kind: "repo", path: f.path, session: child.id, from: "turn", id: t.id, prompt: t.prompt, at: t.at } as DiffSpec }));
      if (files.length) entries.push({ key: `t${t.id}`, at: t.end || t.at, title: t.prompt || "編集", commit: false, files });
    }
    for (const c of commits ?? []) {
      const files = c.files.filter((f) => keep(f.path)).map((f) => ({ ...f, spec: { kind: "repo", path: f.path, session: child.id, from: "commit", id: c.sha, message: c.message, at: c.at } as DiffSpec }));
      if (files.length) entries.push({ key: `c${c.sha}`, at: c.at, title: c.message, commit: true, files });
    }
    entries.sort((a, b) => b.at - a.at);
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
          {turns && commits && entries.length === 0 && <div class="g-none">ありません</div>}
          {entries.map((e) => (
            <div class="g-turn" key={e.key}>
              <div class="g-turn-head" title={e.title}>
                <span class="g-time">{when(e.at)}</span>
                {e.commit && <span class="g-tag">コミット</span>}
                <span class="g-prompt">{e.title}</span>
              </div>
              {e.files.map((f) => (
                <FileRow key={f.path} path={f.path} kind={f.kind} extra={<Stat a={f.added} d={f.removed} />} onOpen={() => onDiff(f.spec)} />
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
            {v.key === "changes" && list.length > 0 && <span class="g-badge plain">{list.length}</span>}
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
      row({ kind: "repo", path, session: child.id }, "この作業の変更", "今", hist.start.added, hist.start.removed),
    );
  for (const e of hist?.entries ?? []) {
    if (e.type === "turn")
      items.push(row({ kind: "repo", path, session: child.id, from: "turn", id: e.id, prompt: e.prompt, at: e.at }, "編集", when(e.end ?? e.at), e.added, e.removed, e.prompt));
    else items.push(row({ kind: "repo", path, session: child.id, from: "commit", id: e.sha, message: e.message, at: e.at }, `コミット「${e.message}」`, when(e.at), e.added, e.removed, e.message));
  }

  return (
    <div class="fh">
      <div class="fh-head" title={path}>
        ファイル履歴：{baseName(path)}
      </div>
      <div class="fh-list">{items.length ? items : <div class="g-none">ありません</div>}</div>
    </div>
  );
}
