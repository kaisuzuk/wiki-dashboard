import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { events } from "../events";
import { rebaseBlock, replaceLines, resolveLink, splitBlocks } from "../markdown/blocks";
import { BlockEditor } from "./BlockEditor";
import { label } from "./RightSidebar";
import { drafts, type Draft } from "../drafts";

/** タスクと案件のノートから新しい作業を始められる */
const workable = (p: string) => /\.md$/i.test(p) && (p.startsWith("3_tasks/") || /^2_projects\/[^/]+\/README\.md$/i.test(p)) && !/\/_[^/]*$/.test(p);

type Props = { path: string; onOpen: (path: string) => void; onNewWork?: (title: string, related: string) => void };
type Editing = { start: number; end: number; original: string; initial?: string };
type ConflictState = { mine: string; editing: Editing; base: FileData; latest: FileData };

const isMarkdown = (p: string) => p.toLowerCase().endsWith(".md");
const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);

/**
 * ノートを整形して表示し、クリックしたブロックだけを Markdown で編集する（F-40）。
 * ほかで変わったらすぐ読み直す（F-07）。編集中に変わったときは、保存時に取り込み直す。
 */
export function NoteView({ path, onOpen, onNewWork }: Props) {
  const [file, setFile] = useState<FileData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [staleWhileEditing, setStale] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [orphan, setOrphan] = useState<Draft | null>(null);
  const restored = useRef(false);
  const body = useRef<HTMLDivElement>(null);

  const reload = (highlight: boolean) =>
    api.read(path).then(
      (f) => {
        setFile(f);
        setError(null);
        if (highlight) {
          setFlash(true);
          setTimeout(() => setFlash(false), 1500);
        }
      },
      () => setError("読み込めませんでした"),
    );

  useEffect(() => {
    setFile(null);
    setEditing(null);
    setConflict(null);
    setError(null);
    setOrphan(null);
    restored.current = false;
    if (!isImage(path)) reload(false);
  }, [path]);

  useEffect(
    () =>
      events.on((ev) => {
        if (ev.type !== "files" || isImage(path)) return;
        const c = ev.changes.find((x) => x.path === path);
        if (!c) return;
        if (c.kind === "deleted") return setError("このファイルは削除されました");
        if (file && c.hash === file.hash) return;
        if (editing) return setStale(true); // 編集中は画面を差し替えない
        reload(!c.self);
      }),
    [path, file, editing],
  );

  const blocks = useMemo(
    () =>
      file && isMarkdown(path)
        ? splitBlocks(file.text, (src) => {
            const p = resolveLink(path, src);
            return p === null ? src : api.rawUrl(p);
          })
        : [],
    [file, path],
  );

  // 前に開いていたときの未保存の編集があれば、そのブロックの編集に戻る
  useEffect(() => {
    if (!file || restored.current || !isMarkdown(path)) return;
    restored.current = true;
    const d = drafts.get(path);
    if (!d || editing) return;
    if (blocks.length === 0 && d.start === 0) {
      setEditing({ start: 0, end: file.text.split("\n").length, original: d.original, initial: d.text });
      return;
    }
    const same = blocks.filter((b) => b.source === d.original);
    const b = same.find((x) => x.start === d.start) ?? (same.length === 1 ? same[0] : undefined);
    if (b) setEditing({ start: b.start, end: b.end, original: d.original, initial: d.text });
    else setOrphan(d);
  }, [file, blocks]);

  const onDraft = (text: string) => {
    if (editing) drafts.set({ path, start: editing.start, end: editing.end, original: editing.original, text });
  };

  // 外部リンクは別のタブで開く
  useLayoutEffect(() => {
    body.current?.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
      if (resolveLink(path, a.getAttribute("href")!) === null && !a.getAttribute("href")!.startsWith("#")) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
    });
  }, [blocks, editing]);

  const onBodyClick = (e: MouseEvent, start: number, end: number, source: string) => {
    const a = (e.target as HTMLElement).closest("a");
    if (a) {
      const p = resolveLink(path, a.getAttribute("href") ?? "");
      if (p !== null) {
        e.preventDefault();
        onOpen(p);
      }
      return;
    }
    if (window.getSelection()?.toString()) return; // 文字を選んでいるときは編集に入らない
    if (!editing && !conflict) setEditing({ start, end, original: source });
  };

  const finish = (f: FileData) => {
    drafts.remove(path);
    setFile(f);
    setEditing(null);
    setStale(false);
    setConflict(null);
  };

  const save = async (mine: string) => {
    if (!file || !editing) return;
    if (mine === editing.original) {
      drafts.remove(path);
      setEditing(null);
      if (staleWhileEditing) reload(true);
      setStale(false);
      return;
    }
    setBusy(true);
    try {
      const text = replaceLines(file.text, editing.start, editing.end, mine);
      const r = await api.write(path, text, file.hash);
      finish({ ...file, text, hash: r.hash, mtime: r.mtime });
    } catch (err) {
      if (!(err instanceof ConflictError)) {
        setNotice("保存できませんでした。もう一度試してください");
        return;
      }
      const latest = await api.read(path);
      const rebased = rebaseBlock(latest.text, editing.original, mine);
      if (rebased !== null) {
        try {
          const r = await api.write(path, rebased, latest.hash);
          finish({ ...latest, text: rebased, hash: r.hash, mtime: r.mtime });
          setNotice("ほかの変更を取り込んで保存しました");
          return;
        } catch {
          /* さらに変わっていたら人に判断してもらう */
        }
      }
      setConflict({ mine, editing, base: file, latest });
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    drafts.remove(path);
    setEditing(null);
    if (staleWhileEditing) reload(true);
    setStale(false);
  };

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  return (
    <div class={`note${flash ? " flash" : ""}`}>
      <div class="note-head">
        <div class="note-path">{path}</div>
        {file && <div class="note-meta">更新 {new Date(file.mtime * 1000).toLocaleString("ja-JP")}</div>}
        {staleWhileEditing && <div class="note-badge">編集中にほかで変更あり</div>}
        {onNewWork && workable(path) && (
          <button class="btn small pri note-work" onClick={() => onNewWork(label(path), path)}>
            新しい作業
          </button>
        )}
      </div>
      {error && <div class="note-error">{error}</div>}
      {notice && <div class="note-notice">{notice}</div>}
      {orphan && (
        <div class="conflict">
          <div class="conflict-title">未保存の編集がありますが、編集していたブロックが見つかりません</div>
          <p class="conflict-desc">ほかでファイルが書き換えられたようです。必要ならコピーして書き直してください。</p>
          <pre>{orphan.text}</pre>
          <div class="conflict-bar">
            <button class="btn" onClick={() => navigator.clipboard?.writeText(orphan.text)}>コピー</button>
            <span class="fill" />
            <button class="btn warn" onClick={() => (drafts.remove(path), setOrphan(null))}>この編集を捨てる</button>
          </div>
        </div>
      )}
      {conflict && (
        <ConflictPanel
          state={conflict}
          onUseMine={async () => {
            const text = replaceLines(conflict.base.text, conflict.editing.start, conflict.editing.end, conflict.mine);
            const r = await api.write(path, text, conflict.latest.hash).catch(() => null);
            if (r) finish({ ...conflict.latest, text, hash: r.hash, mtime: r.mtime });
            else setNotice("さらに変更されたため上書きできませんでした");
          }}
          onDiscard={() => {
            drafts.remove(path);
            setConflict(null);
            setEditing(null);
            setStale(false);
            setFile(conflict.latest);
          }}
        />
      )}
      {isImage(path) && (
        <div class="note-image">
          <img src={api.rawUrl(path)} alt={path} />
        </div>
      )}
      {file && !isMarkdown(path) && <pre class="note-raw">{file.text}</pre>}
      {file && isMarkdown(path) && (
        <div class="md" ref={body}>
          {blocks.length === 0 && !editing && (
            <div class="md-empty" onClick={() => setEditing({ start: 0, end: file.text.split("\n").length, original: file.text })}>
              空のノートです。クリックして書き始める
            </div>
          )}
          {blocks.map((b) =>
            editing && editing.start === b.start ? (
              <BlockEditor key={`e${b.start}`} initial={editing.initial ?? b.source} busy={busy} onSave={save} onCancel={cancel} onChange={onDraft} />
            ) : (
              <div
                key={`${b.start}:${b.source.length}`}
                class={`md-block${editing ? " dim" : ""}`}
                onClick={(e) => onBodyClick(e, b.start, b.end, b.source)}
                dangerouslySetInnerHTML={{ __html: b.html }}
              />
            ),
          )}
          {editing && blocks.length === 0 && <BlockEditor initial={editing.initial ?? file.text} busy={busy} onSave={save} onCancel={cancel} onChange={onDraft} />}
        </div>
      )}
    </div>
  );
}

function ConflictPanel({ state, onUseMine, onDiscard }: { state: ConflictState; onUseMine: () => void; onDiscard: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div class="conflict">
      <div class="conflict-title">編集していた部分が、ほかで書き換えられています</div>
      <p class="conflict-desc">自分の編集を残すか、最新の内容に合わせるかを選んでください。</p>
      <div class="conflict-cols">
        <div>
          <div class="conflict-label">自分の編集</div>
          <pre>{state.mine}</pre>
        </div>
        <div>
          <div class="conflict-label">編集を始めたときの内容</div>
          <pre>{state.editing.original}</pre>
        </div>
      </div>
      <div class="conflict-bar">
        <button
          class="btn"
          onClick={() => navigator.clipboard?.writeText(state.mine).then(() => setCopied(true), () => undefined)}
        >
          {copied ? "コピーしました" : "自分の編集をコピー"}
        </button>
        <span class="fill" />
        <button class="btn" onClick={onDiscard}>
          最新の内容を表示する（自分の編集は捨てる）
        </button>
        <button class="btn warn" onClick={onUseMine}>
          自分の版で上書きする
        </button>
      </div>
    </div>
  );
}
