import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { baseName, gitApi, parentDir, type ChangeKind, type ClaudeTurn, type Commit, type DiffSpec, type GitStatus, type SaveRecord } from "../api";
import { drafts, type Draft } from "../drafts";
import { events } from "../events";
import { refreshGit, useGitStatus } from "../gitStatus";

export type GitView = "changes" | "history";
type View = GitView;
type Props = { activePath: string | null; onDiff: (spec: DiffSpec) => void; view: View; onView: (v: View) => void };

const VIEWS: { key: View; label: string }[] = [
  { key: "changes", label: "変更" },
  { key: "history", label: "履歴" },
];

/** 覚えている切り替えを、変更か履歴にそろえる */
export const gitView = (v: string | undefined): View => (v === "history" || v === "claude" || v === "saves" ? "history" : "changes");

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
    <div class="g-row" title={path}>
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

type Entry =
  | { type: "edit"; key: string; at: number; title: string; files: { path: string; kind: ChangeKind; spec: DiffSpec }[] }
  | { type: "commit"; key: string; at: number; title: string; files: { path: string; kind: ChangeKind; spec: DiffSpec }[] };

/** 左サイドバーの「変更と履歴」。変更（確認待ち・未保存・コミット前）と、履歴（編集・保存・コミットを時刻順）。 */
export function GitPanel({ activePath, onDiff, view, onView: setView }: Props) {
  const shared = useGitStatus();
  const [status, setStatus] = useState<GitStatus | null>(shared);
  useEffect(() => setStatus(shared), [shared]);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn?: boolean } | null>(null);
  const [draftList, setDraftList] = useState<Draft[]>(drafts.all());
  const [turns, setTurns] = useState<ClaudeTurn[] | null>(null);
  const [saves, setSaves] = useState<SaveRecord[] | null>(null);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [onlyFile, setOnlyFile] = useState(true);
  /** 履歴で開いているまとまり（初めはたたむ） */
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setOpened((o) => {
      const n = new Set(o);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  const timer = useRef<number | undefined>(undefined);

  const file = activePath && !activePath.startsWith("diff:") ? activePath : null;
  const historyPath = onlyFile && file ? file : undefined;

  const refresh = useCallback(() => {
    refreshGit();
    if (view !== "history") return;
    gitApi.claude().then((r) => setTurns(r.turns), () => undefined);
    gitApi.saves().then(setSaves, () => undefined);
    gitApi.log(historyPath).then(setCommits, () => undefined);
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

  const review = status?.review ?? [];
  const inReview = new Set(review.map((r) => r.path));
  const changes = (status?.changes ?? []).filter((c) => !inReview.has(c.path));
  /** 形式の検査で見つかったところ（ファイルの行の右に「!」。マウスを置くと中身） */
  const lintMark = (path: string) => {
    const found = status?.lint?.[path];
    if (!found?.length) return null;
    const error = found.some((i) => i.level === "error");
    return (
      <span class={`g-lint${error ? " error" : ""}`} title={found.map((i) => `${i.line}行目：${i.message}`).join("\n")}>
        !{found.length}
      </span>
    );
  };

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
      setNotice({ text: `${r.files.length}件をコミットしました` });
      refresh();
    } catch (e) {
      setNotice({ text: `コミットできませんでした（${(e as Error).message}）`, warn: true });
    } finally {
      setBusy(false);
    }
  };

  const toggleAll = (v: boolean) => setUnchecked(v ? new Set() : new Set(changes.map((c) => c.path)));

  const changesView = () => (
    <>
      <div class="g-list">
        {review.length > 0 && (
          <>
            <div class="g-sec">
              確認待ち <span class="g-num warn">{review.length}</span>
              <span class="fill" />
              <button class="link" disabled={busy} onClick={approveAll}>
                すべて承認
              </button>
            </div>
            {review.map((r) => (
              <FileRow
                key={`r${r.path}`}
                path={r.path}
                kind={r.kind}
                time={when(r.updated)}
                extra={
                  <>
                    {lintMark(r.path)}
                    {r.prompts.length > 1 && (
                      <span class="g-times" title={r.prompts.join("\n")}>
                        （{r.prompts.length}回）
                      </span>
                    )}
                    <span class="g-stat" title={r.prompts.join("\n")}>
                      <span class="add">＋{r.added}</span> <span class="del">−{r.removed}</span>
                    </span>
                  </>
                }
                onOpen={() => onDiff({ kind: "review", path: r.path })}
              />
            ))}
          </>
        )}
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
            <input type="checkbox" checked={selected.length === changes.length} onChange={(e) => toggleAll((e.target as HTMLInputElement).checked)} />
          )}
          コミット前 <span class="g-num">{changes.length}</span>
        </div>
        {changes.length === 0 && <div class="g-none">ありません</div>}
        {changes.map((c) => (
          <FileRow
            key={c.path}
            path={c.path}
            kind={c.kind}
            extra={lintMark(c.path)}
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
      {notice && <div class={`g-notice${notice.warn ? " warn" : ""}`}>{notice.text}</div>}
      {changes.length > 0 && (
        <div class="g-commit">
          <textarea
            rows={1}
            placeholder="コミットの説明"
            value={message}
            onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") commit();
            }}
          />
          <button class="btn pri" disabled={busy || !selected.length} onClick={commit}>
            {busy ? "コミット中…" : `コミット（${selected.length}件）`}
          </button>
        </div>
      )}
    </>
  );

  const historyView = () => {
    const keep = (p: string) => !historyPath || p === historyPath;
    const entries: Entry[] = [];
    for (const t of turns ?? []) {
      const files = t.files.filter((f) => keep(f.path)).map((f) => ({ ...f, spec: { kind: "claude", path: f.path, id: t.id, prompt: t.prompt, at: t.at } as DiffSpec }));
      if (files.length) entries.push({ type: "edit", key: `t${t.id}`, at: t.end || t.at, title: t.prompt || "編集", files });
    }
    for (const sv of saves ?? []) {
      if (!keep(sv.path)) continue;
      entries.push({ type: "edit", key: `s${sv.id}`, at: sv.at, title: "保存", files: [{ path: sv.path, kind: sv.before === null ? "added" : "modified", spec: { kind: "save", path: sv.path, id: sv.id, at: sv.at } }] });
    }
    for (const c of commits ?? []) {
      const files = c.files.filter((f) => keep(f.path)).map((f) => ({ ...f, spec: { kind: "commit", path: f.path, sha: c.sha, message: c.message, at: c.at } as DiffSpec }));
      if (files.length) entries.push({ type: "commit", key: `c${c.sha}`, at: c.at, title: c.message, files });
    }
    entries.sort((a, b) => b.at - a.at);
    return (
      <>
        {file && <Scope onlyFile={onlyFile} setOnlyFile={setOnlyFile} file={file} />}
        <div class="g-list">
          {turns && saves && commits && entries.length === 0 && <div class="g-none">ありません</div>}
          {entries.map((e) => {
            const open = opened.has(e.key);
            return (
              <div class={`g-turn${e.type === "commit" ? " commit" : ""}`} key={e.key}>
                <button class="g-turn-head" title={e.title} aria-expanded={open} onClick={() => toggle(e.key)}>
                  <span class="g-caret">{open ? "⌄" : "›"}</span>
                  <span class="g-time">{when(e.at)}</span>
                  {e.type === "commit" && <span class="g-tag">コミット</span>}
                  <span class="g-prompt">{e.title}</span>
                  <span class="g-count">{e.files.length}</span>
                </button>
                {open && e.files.map((f) => (
                  <FileRow key={f.path} path={f.path} kind={f.kind} onOpen={() => onDiff(f.spec)} />
                ))}
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const body = () => {
    if (status && !status.enabled)
      return (
        <div class="g-empty">
          <p>Wiki の履歴はまだありません。</p>
          <button class="btn pri" onClick={() => gitApi.init().then(setStatus).then(refreshGit)}>
            履歴を始める
          </button>
        </div>
      );
    return view === "history" ? historyView() : changesView();
  };

  const count = review.length + draftList.length + changes.length;
  return (
    <div class="explorer git-panel">
      <div class="pane-title">変更と履歴</div>
      <div class="seg g-views">
        {VIEWS.map((v) => (
          <button key={v.key} class={`seg-btn${view === v.key ? " on" : ""}`} onClick={() => setView(v.key)}>
            {v.label}
            {v.key === "changes" && count > 0 && <span class={`g-badge${review.length + draftList.length ? "" : " plain"}`}>{count}</span>}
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
