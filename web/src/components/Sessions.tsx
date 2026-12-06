import { useEffect, useMemo, useState } from "preact/hooks";
import { baseName, parentDir, sessionApi, type Child, type DiffSpec, type Entry, type RepoChanges, type RepoFile, type SessionsInfo } from "../api";
import { events } from "../events";
import { FileRow } from "./GitPanel";
import { createMarkdown } from "../markdown/blocks";
import { label, loadOptions } from "./RightSidebar";

const md = createMarkdown();
const agentName = (info: SessionsInfo | null, id: string) => info?.agents.find((a) => a.id === id)?.name ?? id;
const repoOf = (info: SessionsInfo | null, id: string) => info?.repos.find((r) => r.id === id);

/** 新しい作業（子セッション）を作る。画面の中で入力する（モーダルにしない）。 */
export function NewSession({ info, onCreated, related: initial }: { info: SessionsInfo | null; onCreated: (c: Child) => void; related?: string | null }) {
  const [title, setTitle] = useState("");
  const [repo, setRepo] = useState("");
  const [agent, setAgent] = useState("");
  const [related, setRelated] = useState(initial ?? "");
  const [prompt, setPrompt] = useState("");
  const [options, setOptions] = useState<{ path: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void loadOptions().then(setOptions), []);
  useEffect(() => {
    if (info && !repo) setRepo(info.repos.find((r) => r.exists)?.id ?? info.repos[0]?.id ?? "");
    if (info && !agent) setAgent(info.agents[0]?.id ?? "");
  }, [info]);

  if (!info) return <div class="sess-page">読み込み中…</div>;
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await sessionApi.create({ repo, agent, title: title.trim(), related: related || null, prompt });
      const c = r.children.find((x) => x.id === r.created);
      if (c) onCreated(c);
    } catch (e) {
      setError(`作れませんでした（${(e as Error).message}）`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="sess-page">
      <h1 class="sess-h">新しい作業</h1>
      <p class="sess-lead">
        リポジトリで AI と1つの作業をする場所を作ります。「作って始める」で作業記録が始まり、AI はここに入れた内容（関連するタスクのノートも含めて）を最初の指示として作業を始めます。
      </p>
      {info.repos.length === 0 ? (
        <div class="sess-empty">
          <p>リポジトリがまだ設定されていません。設定ファイル（~/.config/wikidash/config.toml）に書いて、サーバーを起動し直してください。</p>
          <pre class="sess-code">{`[[repo]]\nname = "wiki-dashboard"\npath = "~/workspace/Github/wiki-dashboard"`}</pre>
        </div>
      ) : (
        <div class="sess-form">
          <label class="sess-field">
            <span>作業名</span>
            <input
              value={title}
              placeholder="例：ログイン画面の不具合を直す"
              onInput={(e) => setTitle(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && !busy && repo && agent && create()}
            />
          </label>
          <label class="sess-field">
            <span>リポジトリ</span>
            <select value={repo} onChange={(e) => setRepo(e.currentTarget.value)}>
              {info.repos.map((r) => (
                <option key={r.id} value={r.id} disabled={!r.exists}>
                  {r.name}
                  {r.exists ? "" : "（フォルダーがない）"}
                </option>
              ))}
            </select>
          </label>
          <div class="sess-field">
            <span>AI</span>
            <div class="seg">
              {info.agents.map((a) => (
                <button key={a.id} class={`seg-btn${agent === a.id ? " on" : ""}`} onClick={() => setAgent(a.id)}>
                  {a.name}
                </button>
              ))}
            </div>
          </div>
          <label class="sess-field">
            <span>関連</span>
            <select value={related} onChange={(e) => setRelated(e.currentTarget.value)}>
              <option value="">なし</option>
              {options.map((o) => (
                <option key={o.path} value={o.path}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label class="sess-field top">
            <span>指示</span>
            <textarea rows={4} value={prompt} placeholder="AI に最初に伝えること（任意）。例：python3 -m unittest で失敗するテストを直して" onInput={(e) => setPrompt(e.currentTarget.value)} />
          </label>
          <div class="sess-actions">
            <button class="btn pri" disabled={busy || !repo || !agent} onClick={create}>
              作って始める
            </button>
            {error && <span class="warn">{error}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

/** 子セッションの概要（タブを何も開いていないとき） */
export function ChildHome({ child, info, onWiki, onTerminal, onFinish }: {
  child: Child; info: SessionsInfo | null; onWiki: (path: string) => void; onTerminal: () => void; onFinish: (outcome: "done" | "paused") => Promise<unknown>;
}) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => {
    if (!msg || msg.warn) return;
    const t = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(t);
  }, [msg]);
  const reporting = child.state === "reporting";
  const finish = async (outcome: "done" | "paused") => {
    setChoosing(false);
    setBusy(true);
    try {
      await onFinish(outcome);
    } catch (e) {
      setMsg({ text: `閉じられませんでした（${(e as Error).message}）。もう一度押してください`, warn: true });
    } finally {
      setBusy(false);
    }
  };
  const repo = repoOf(info, child.repo);
  const agent = agentName(info, child.agent);
  return (
    <div class="sess-page">
      <h1 class="sess-h">{child.title}</h1>
      <dl class="sess-info">
        <dt>リポジトリ</dt>
        <dd>
          {repo?.name ?? child.repo} <code>{repo?.path}</code>
        </dd>
        <dt>AI</dt>
        <dd>{agent}</dd>
        <dt>関連</dt>
        <dd>
          {child.related ? (
            <button class="link-btn" onClick={() => onWiki(child.related!)}>
              {label(child.related)}
            </button>
          ) : (
            "なし"
          )}
        </dd>
        {child.prompt && (
          <>
            <dt>指示</dt>
            <dd class="sess-prompt">{child.prompt}</dd>
          </>
        )}
        <dt>作成</dt>
        <dd>{new Date(child.created * 1000).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</dd>
      </dl>
      {reporting ? (
        <div class="sess-reporting">
          <b>{child.outcome === "paused" ? "中断" : "完了"}の報告を待っています</b>
          <span>{agent} が報告を書いています（下のターミナル）。書けたら親の Claude に渡し、Wiki に反映させて、このタブを閉じます。</span>
        </div>
      ) : (
        <div class="sess-actions">
          <button class="btn pri" onClick={() => (onTerminal(), setMsg({ text: "下のターミナルに入力できます" }))}>
            {agent} と話す
          </button>
          <span class="fill" />
          {choosing ? (
            <span class="sess-choose">
              <span>どちらで閉じますか</span>
              <button class="btn pri" disabled={busy} onClick={() => finish("done")} title="作業記録を終え、AI に報告を書かせて親に渡します">
                完了
              </button>
              <button class="btn" disabled={busy} onClick={() => finish("paused")} title="作業記録を「（中断）」で終え、AI に途中までの報告を書かせて親に渡します">
                中断
              </button>
              <button class="link-btn" onClick={() => setChoosing(false)}>
                やめる
              </button>
            </span>
          ) : (
            <button class="btn danger" disabled={busy} onClick={() => setChoosing(true)}>
              この作業を閉じる
            </button>
          )}
        </div>
      )}
      {msg && <p class={`sess-msg${msg.warn ? " warn" : ""}`}>{msg.text}</p>}
      <p class="sess-note">左のエクスプローラーでリポジトリのファイルを読めます（書き換えは AI かエディターで行います）。</p>
    </div>
  );
}

/** リポジトリのエクスプローラー（読むだけ） */
export function RepoExplorer({ child, info, activePath, onOpen }: { child: Child; info: SessionsInfo | null; activePath: string | null; onOpen: (p: string) => void }) {
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));
  const [error, setError] = useState(false);
  const load = (dir: string) =>
    sessionApi.tree(child.repo, dir).then(
      (r) => setChildren((c) => ({ ...c, [dir]: r.entries })),
      () => dir === "" && setError(true),
    );
  useEffect(() => {
    setChildren({});
    setOpen(new Set([""]));
    setError(false);
    load("");
  }, [child.repo]);

  const toggle = (dir: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(dir)) n.delete(dir);
      else {
        n.add(dir);
        if (!children[dir]) load(dir);
      }
      return n;
    });

  const render = (dir: string, depth: number): preact.JSX.Element[] =>
    (children[dir] ?? []).flatMap((e) => {
      const row = (
        <div
          key={e.path}
          class={`tree-row${e.path === activePath ? " active" : ""}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={e.path}
          onClick={() => (e.kind === "dir" ? toggle(e.path) : onOpen(e.path))}
        >
          <span class="tree-twisty">{e.kind === "dir" ? (open.has(e.path) ? "⌄" : "›") : ""}</span>
          <span class="tree-name">{e.name}</span>
        </div>
      );
      return e.kind === "dir" && open.has(e.path) ? [row, ...render(e.path, depth + 1)] : [row];
    });

  return (
    <div class="explorer">
      <div class="pane-title" title={repoOf(info, child.repo)?.path}>
        {repoOf(info, child.repo)?.name ?? child.repo}
      </div>
      {error ? <p class="g-none">リポジトリのフォルダーを読めません。設定ファイルの [[repo]] の path を確かめてください。</p> : <div class="tree">{render("", 0)}</div>}
    </div>
  );
}

/** リポジトリのファイルを読むだけで表示する（Markdown は整形、ほかはそのまま） */
export function RepoView({ repo, path }: { repo: string; path: string }) {
  const [file, setFile] = useState<RepoFile | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    setFile(null);
    sessionApi.file(repo, path).then(setFile, () => setError(true));
  }, [repo, path]);
  const isMd = /\.(md|markdown)$/i.test(path);
  const html = useMemo(() => (file && isMd ? md.render(file.text, { imageSrc: () => "" }) : ""), [file, isMd]);
  return (
    <div class="repo-view">
      <div class="repo-head">
        <span class="repo-name">{baseName(path)}</span>
        <span class="repo-dir">{parentDir(path)}</span>
        <span class="fill" />
        <span class="repo-ro">読むだけ</span>
      </div>
      {error && <p class="note-error">ファイルを読めませんでした</p>}
      {file?.binary && <p class="g-none">テキストではないファイルです（{Math.round(file.size / 1024)} KB）</p>}
      {file?.truncated && <p class="g-none">大きいファイルなので、最初の 1MB だけを表示しています</p>}
      {file && !file.binary && (isMd ? <div class="md repo-md" dangerouslySetInnerHTML={{ __html: html }} onClick={(e) => (e.target as HTMLElement).closest("a") && e.preventDefault()} /> : <pre class="repo-code">{file.text}</pre>)}
    </div>
  );
}


/** 子セッションの左「この作業の変更」：作業を始めたときから変わったファイル（AI のコミットも含む）。押すと比較タブを開く。 */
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

export function RepoChangesPanel({ child, info, data, onDiff }: { child: Child; info: SessionsInfo | null; data: RepoChanges | null; onDiff: (spec: DiffSpec) => void }) {
  const list = data?.changes ?? [];
  return (
    <div class="explorer git-panel">
      <div class="pane-title" title={repoOf(info, child.repo)?.path}>
        この作業の変更
      </div>
      <div class="g-list">
        {data && !data.git && <div class="g-none">このリポジトリは Git で管理されていないため、変更を出せません。</div>}
        {data?.git && (
          <>
            <div class="g-sec" title={data.since === "start" ? "作業を始めたときの状態と今を比べます（AI のコミットも含む）" : "最後のコミットと今を比べます"}>
              {data.since === "start" ? "作業を始めてから" : "最後のコミットから"} <span class="g-num">{list.length}</span>
            </div>
            {list.length === 0 && <div class="g-none">ありません</div>}
            {list.map((r) => (
              <FileRow
                key={r.path}
                path={r.path}
                kind={r.kind}
                extra={
                  <span class="g-stat">
                    <span class="add">＋{r.added}</span> <span class="del">−{r.removed}</span>
                  </span>
                }
                onOpen={() => onDiff({ kind: "repo", path: r.path, session: child.id })}
              />
            ))}
          </>
        )}
        {!data && <div class="g-none">読み込み中…</div>}
      </div>
    </div>
  );
}
