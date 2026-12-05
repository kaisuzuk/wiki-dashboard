import { useEffect, useMemo, useState } from "preact/hooks";
import { baseName, parentDir, sessionApi, type Child, type Entry, type RepoFile, type SessionsInfo } from "../api";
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
      const r = await sessionApi.create({ repo, agent, title: title.trim(), related: related || null });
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
      <p class="sess-lead">リポジトリで AI と1つの作業をする場所を作ります。作ると上にタブができ、エクスプローラー・ターミナル・作業記録がその作業に切り替わります。</p>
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
export function ChildHome({ child, info, onWiki, onTerminal, onRecord, onEnd }: {
  child: Child; info: SessionsInfo | null; onWiki: (path: string) => void; onTerminal: () => void; onRecord: () => void; onEnd: () => Promise<unknown>;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => {
    if (!msg || msg.warn) return;
    const t = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(t);
  }, [msg]);
  const end = async () => {
    if (!armed) return setArmed(true);
    setArmed(false);
    setBusy(true);
    setMsg({ text: "AI を終了しています…" });
    try {
      await onEnd();
    } catch (e) {
      setMsg({ text: `閉じられませんでした（${(e as Error).message}）。もう一度押してください`, warn: true });
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const repo = repoOf(info, child.repo);
  return (
    <div class="sess-page">
      <h1 class="sess-h">{child.title}</h1>
      <dl class="sess-info">
        <dt>リポジトリ</dt>
        <dd>
          {repo?.name ?? child.repo} <code>{repo?.path}</code>
        </dd>
        <dt>AI</dt>
        <dd>{agentName(info, child.agent)}</dd>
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
        <dt>作成</dt>
        <dd>{new Date(child.created * 1000).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</dd>
      </dl>
      <div class="sess-actions">
        <button class="btn pri" onClick={() => (onTerminal(), setMsg({ text: "下のターミナルに入力できます" }))}>
          {agentName(info, child.agent)} と話す
        </button>
        <button class="btn" onClick={() => (onRecord(), setMsg({ text: "右の「今日の時間」に作業名と関連を入れました。「開始」で記録が始まります" }))}>
          作業記録に入れる
        </button>
        <span class="fill" />
        <button class={`btn danger${armed ? " armed" : ""}`} disabled={busy} onClick={end} title="AI を終了して、このタブを閉じます">
          {armed ? "もう一度押すと閉じます" : "この作業を閉じる"}
        </button>
      </div>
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
