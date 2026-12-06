import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { baseName, gitApi, parentDir, type ChangeKind, type ClaudeTurn, type Commit, type DiffSpec, type GitStatus, type SaveRecord } from "../api";
import { drafts, type Draft } from "../drafts";
import { events } from "../events";
import { refreshGit, useGitStatus } from "../gitStatus";

export type GitView = "review" | "changes" | "claude" | "saves" | "history";
type View = GitView;
type Props = { activePath: string | null; onDiff: (spec: DiffSpec) => void; view: View; onView: (v: View) => void };

const VIEWS: { key: View; label: string }[] = [
  { key: "review", label: "確認" },
  { key: "changes", label: "変更" },
  { key: "claude", label: "AI" },
  { key: "saves", label: "保存" },
  { key: "history", label: "履歴" },
];

export const KIND: Record<ChangeKind, { mark: string; label: string }> = {
  added: { mark: "A", label: "追加" },
  modified: { mark: "M", label: "変更" },
  deleted: { mark: "D", label: "削除" },
};

export const when = (at: number) => {
  const d = new Date(at * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function FileRow({ path, kind, time, checked, onCheck, onOpen, extra }: {
  path: string; kind?: ChangeKind; time?: string; checked?: boolean; onCheck?: (v: boolean) => void; onOpen: () => void; extra?: ComponentChildren;
}) {
  return (
    <div class="g-row" title={`${path}\nクリックで比較を開く`}>
      {onCheck && <input type="checkbox" checked={checked} onChange={(e) => onCheck((e.target as HTMLInputElement).checked)} />}
      <button class="g-file" onClick={onOpen}>
        {kind && <span class={`g-kind ${kind}`} title={KIND[kind].label}>{KIND[kind].mark}</span>}
        <span class="g-name">{baseName(path)}</span>
        <span class="g-dir">{parentDir(path)}</span>
      </button>
      {extra}
      {time && <span class="g-time">{time}</span>}
    </div>
  );
}

/** 左サイドバーの「変更」：コミット（F-11）と、未保存・Claude の編集・保存履歴・コミットの履歴（F-42）。 */
export function GitPanel({ activePath, onDiff, view, onView: setView }: Props) {
  const shared = useGitStatus();
  const [status, setStatus] = useState<GitStatus | null>(shared);
  useEffect(() => setStatus(shared), [shared]);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [draftList, setDraftList] = useState<Draft[]>(drafts.all());
  const [turns, setTurns] = useState<{ turns: ClaudeTurn[]; active: number } | null>(null);
  const [saves, setSaves] = useState<SaveRecord[] | null>(null);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [onlyFile, setOnlyFile] = useState(true);
  const timer = useRef<number | undefined>(undefined);

  const file = activePath && !activePath.startsWith("diff:") ? activePath : null;
  const historyPath = onlyFile && file ? file : undefined;

  const refresh = useCallback(() => {
    refreshGit();
    if (view === "claude") gitApi.claude().then(setTurns, () => undefined);
    if (view === "saves") gitApi.saves().then(setSaves, () => undefined);
    if (view === "history") gitApi.log(historyPath).then(setCommits, () => undefined);
  }, [view, historyPath]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const off = events.on((ev) => {
      if (ev.type !== "files" && ev.type !== "git") return;
      clearTimeout(timer.current);
      timer.current = window.setTimeout(refresh, 400);
    });
    const offDrafts = drafts.on(() => setDraftList(drafts.all()));
    return () => {
      off();
      offDrafts();
      clearTimeout(timer.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const changes = status?.changes ?? [];
  const review = status?.review ?? [];

  const approveAll = async () => {
    setBusy(true);
    try {
      const r = await gitApi.approve(review.map((x) => x.path));
      setNotice({ text: `${r.approved.length}件を承認しました` });
      refresh();
    } catch (e) {
      setNotice({ text: `承認できませんでした（${(e as Error).message}）`, warn: true });
    } finally {
      setBusy(false);
    }
  };
  const selected = changes.filter((c) => !unchecked.has(c.path));

  const commit = async () => {
    if (!selected.length) return;
    setBusy(true);
    try {
      const r = await gitApi.commit(selected.map((c) => c.path), message.trim());
      setMessage("");
      setUnchecked(new Set());
      const idx = r.indexes.length ? `。索引 ${r.indexes.length}件を作り直して一緒に入れました` : "";
      setNotice({ text: `${r.files.length}件をコミットしました${idx}` });
      refresh();
    } catch (e) {
      setNotice({ text: `コミットできませんでした（${(e as Error).message}）`, warn: true });
    } finally {
      setBusy(false);
    }
  };

  const toggleAll = (v: boolean) => setUnchecked(v ? new Set() : new Set(changes.map((c) => c.path)));

  const body = () => {
    if (status && !status.enabled)
      return (
        <div class="g-empty">
          <p>Wiki の Git 履歴がまだありません。</p>
          <p>履歴は Wiki の外のこのフォルダーに置きます（設定ファイルの [git] dir で変えられます）。</p>
          <code class="g-code">{status.dir}</code>
          <button class="btn pri" onClick={() => gitApi.init().then(setStatus).then(refreshGit)}>
            履歴を始める
          </button>
        </div>
      );
    if (view === "review")
      return (
        <>
          <div class="g-commit">
            <div class="g-hint">
              AI が書き換えたタスク・案件・ノートです。押すと比較を開き、「承認」か「元に戻す」を選べます。Daily は確認なしで入り、「Claude」の一覧からいつでも戻せます。
            </div>
            <button class="btn" disabled={busy || !review.length} onClick={approveAll}>
              すべて承認（{review.length}件）
            </button>
            {notice && <div class={`g-notice${notice.warn ? " warn" : ""}`}>{notice.text}</div>}
          </div>
          <div class="g-list">
            <div class="g-sec">
              確認待ち <span class={`g-num${review.length ? " warn" : ""}`}>{review.length}</span>
            </div>
            {review.length === 0 && <div class="g-none">ありません</div>}
            {review.map((r) => (
              <FileRow
                key={r.path}
                path={r.path}
                kind={r.kind}
                time={when(r.updated)}
                extra={
                  <span class="g-stat" title={r.prompts.map((p) => `指示：${p}`).join("\n")}>
                    <span class="add">＋{r.added}</span> <span class="del">−{r.removed}</span>
                  </span>
                }
                onOpen={() => onDiff({ kind: "review", path: r.path })}
              />
            ))}
          </div>
        </>
      );
    if (view === "changes")
      return (
        <>
          <div class="g-commit">
            <textarea
              rows={2}
              placeholder="コミットの説明（空なら自動でつける）"
              value={message}
              onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") commit();
              }}
            />
            <button class="btn pri" disabled={busy || !selected.length} onClick={commit}>
              {busy ? "コミット中…" : `コミット（${selected.length}件）`}
            </button>
            <div class="g-hint">索引と一覧（_index.md）も作り直して一緒に入れます</div>
            {notice && <div class={`g-notice${notice.warn ? " warn" : ""}`}>{notice.text}</div>}
          </div>
          <div class="g-list">
            {draftList.length > 0 && (
              <>
                <div class="g-sec">
                  未保存 <span class="g-num warn">{draftList.length}</span>
                </div>
                {draftList.map((d) => (
                  <FileRow key={`d${d.path}`} path={d.path} time="編集中" onOpen={() => onDiff({ kind: "draft", path: d.path })} />
                ))}
              </>
            )}
            <div class="g-sec">
              {changes.length > 0 && (
                <input type="checkbox" title="すべて選ぶ" checked={selected.length === changes.length} onChange={(e) => toggleAll((e.target as HTMLInputElement).checked)} />
              )}
              コミットしていない変更 <span class="g-num">{changes.length}</span>
            </div>
            {changes.length === 0 && <div class="g-none">ありません</div>}
            {changes.map((c) => (
              <FileRow
                key={c.path}
                path={c.path}
                kind={c.kind}
                checked={!unchecked.has(c.path)}
                onCheck={(v) =>
                  setUnchecked((u) => {
                    const n = new Set(u);
                    if (v) n.delete(c.path);
                    else n.add(c.path);
                    return n;
                  })
                }
                onOpen={() => onDiff({ kind: "head", path: c.path })}
              />
            ))}
          </div>
          {status?.last && (
            <div class="g-foot" title={status.last.message}>
              最後のコミット {when(status.last.at)}「{status.last.message}」
            </div>
          )}
        </>
      );
    if (view === "claude")
      return (
        <div class="g-list">
          {turns && turns.active > 0 && <div class="g-live">AI が応答中…（終わると編集したファイルがここに出ます）</div>}
          {turns && turns.turns.length === 0 && (
            <div class="g-none">
              まだありません。ダッシュボードのターミナルで動かす Claude Code と Copilot CLI が、応答ごとに編集したファイルをここに残します。
            </div>
          )}
          {turns?.turns.map((t) => (
            <div class="g-turn" key={t.id}>
              <div class="g-turn-head" title={t.prompt}>
                <span class="g-time">{when(t.at)}</span>
                <span class="sess-agent g-agent">{t.agent === "copilot" ? "Copilot" : "Claude"}</span>
                <span class="g-prompt">{t.prompt || "（指示なし）"}</span>
              </div>
              {t.files.map((f) => (
                <FileRow key={f.path} path={f.path} kind={f.kind} onOpen={() => onDiff({ kind: "claude", path: f.path, id: t.id, prompt: t.prompt, at: t.at })} />
              ))}
            </div>
          ))}
        </div>
      );
    if (view === "saves") {
      const list = (saves ?? []).filter((s) => !(onlyFile && file) || s.path === file);
      return (
        <>
          {file && <Scope onlyFile={onlyFile} setOnlyFile={setOnlyFile} file={file} />}
          <div class="g-list">
            {saves && list.length === 0 && <div class="g-none">画面から保存すると、保存前と保存後がここに残ります。</div>}
            {list.map((s) => (
              <FileRow key={s.id} path={s.path} kind={s.before === null ? "added" : "modified"} time={when(s.at)} onOpen={() => onDiff({ kind: "save", path: s.path, id: s.id, at: s.at })} />
            ))}
          </div>
        </>
      );
    }
    return (
      <>
        {file && <Scope onlyFile={onlyFile} setOnlyFile={setOnlyFile} file={file} />}
        <div class="g-list">
          {commits && commits.length === 0 && <div class="g-none">コミットはまだありません。</div>}
          {commits?.map((c) => (
            <div class="g-turn" key={c.sha}>
              <div class="g-turn-head" title={c.message}>
                <span class="g-time">{when(c.at)}</span>
                <span class="g-prompt">{c.message}</span>
              </div>
              {(historyPath ? c.files.filter((f) => f.path === historyPath) : c.files).map((f) => (
                <FileRow key={f.path} path={f.path} kind={f.kind} onOpen={() => onDiff({ kind: "commit", path: f.path, sha: c.sha, message: c.message, at: c.at })} />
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
        {VIEWS.map((v) => (
          <button key={v.key} class={`seg-btn${view === v.key ? " on" : ""}`} onClick={() => setView(v.key)}>
            {v.label}
            {v.key === "changes" && changes.length + draftList.length > 0 ? ` ${changes.length + draftList.length}` : ""}
            {v.key === "review" && review.length > 0 && <span class="g-badge">{review.length}</span>}
          </button>
        ))}
      </div>
      {body()}
    </div>
  );
}

function Scope({ onlyFile, setOnlyFile, file }: { onlyFile: boolean; setOnlyFile: (v: boolean) => void; file: string }) {
  return (
    <div class="g-scope">
      <label title={file}>
        <input type="checkbox" checked={onlyFile} onChange={(e) => setOnlyFile((e.target as HTMLInputElement).checked)} />
        開いているファイルだけ（{baseName(file)}）
      </label>
    </div>
  );
}
