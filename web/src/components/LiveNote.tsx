import { useEffect, useRef, useState } from "preact/hooks";
import { api, ConflictError, type FileData } from "../api";
import { drafts } from "../drafts";
import { events } from "../events";
import { rebaseBlock } from "../markdown/blocks";
import { LiveEditor } from "./LiveEditor";

type Props = {
  path: string;
  onOpen: (path: string) => void;
  onNewWork?: () => void;
};

/** 入力が止まってから保存するまでの時間 */
export const AUTOSAVE_MS = 2000;

/** 同じノートを開いているエディタ（分割の左右）どうしで、書き換えと保存を伝える */
type LiveMsg = { from: symbol; text?: string; file?: FileData };
const peers = new Map<string, Set<(m: LiveMsg) => void>>();
const tell = (path: string, m: LiveMsg) => peers.get(path)?.forEach((l) => l(m));

/**
 * ノート全体をライブプレビューで編集し、Obsidian と同じく自動で保存する。
 * 入力が止まって AUTOSAVE_MS たったとき、エディタからフォーカスが外れたとき、ほかのノートやタブに切り替えたとき、
 * ページを閉じる・再読み込みする前に保存する。Ctrl/⌘+S・Ctrl/⌘+Enter はすぐ保存する。
 * 保存していない内容は下書き（drafts）に持ち、ほかで変わっていたら上書きせずに最新版との比較を出す。
 */
export function LiveNote({ path, onOpen, onNewWork }: Props) {
  const [file, setFile] = useState<FileData | null>(null);
  const [revision, setRevision] = useState(0);
  const [latest, setLatest] = useState<FileData | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const reading = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const mounted = useRef(true);
  const me = useRef(Symbol());
  /** エディタに出している内容 */
  const shown = useRef("");
  const [external, setExternal] = useState<{ text: string; n: number } | null>(null);

  const accept = (next: FileData) => {
    shown.current = drafts.get(path)?.whole ? drafts.get(path)!.text : next.text;
    setExternal(null);
    setFile(next);
    setLatest(null);
    setMessage("");
    setRevision((n) => n + 1);
  };

  const cancelTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  /** 下書きを保存する。ほかで変わっていれば（latest があれば）overwrite のときだけ書く。 */
  const save = async (overwrite = false, keepalive = false) => {
    cancelTimer();
    const draft = drafts.get(path);
    const base = latestRef.current ?? fileRef.current;
    if (!draft?.whole || !base || pending.current || (latestRef.current && !overwrite)) return;
    const text = draft.text;
    pending.current = true;
    reading.current++; // 保存の前に始めた読み込みの結果は使わない
    if (mounted.current) setBusy(true);
    try {
      const saved = await api.write(path, text, base.hash, keepalive);
      const now = drafts.get(path);
      // 保存中に書き足した分は、保存した内容を元にした下書きとして残し、続けて保存する
      if (now?.whole && now.text !== text) {
        drafts.set({ ...now, original: text, end: text.split("\n").length });
        schedule();
      } else drafts.remove(path);
      const next = { ...base, ...saved, text };
      fileRef.current = next;
      tell(path, { from: me.current, file: next });
      latestRef.current = null;
      if (mounted.current) {
        setFile(next);
        setLatest(null);
        setMessage("");
      }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ConflictError) {
        try {
          setLatest(await api.read(path));
          setMessage("");
        } catch {
          setMessage("保存先の最新版を読み込めませんでした。編集内容は保持しています");
        }
      } else {
        setMessage("保存できませんでした。編集内容は保持しています");
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const schedule = () => {
    cancelTimer();
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
  };

  const refresh = async () => {
    const request = ++reading.current;
    try {
      const next = await api.read(path);
      if (request !== reading.current || pending.current) return;
      let draft = drafts.get(path);
      // 行の範囲だけの下書き（whole でないもの）は、ノート全体の下書きに直す。元の範囲が見つからなければ最後に足して比較を出す
      if (draft && !draft.whole) {
        const merged = rebaseBlock(next.text, draft.original, draft.text);
        const lines = next.text.split("\n").length;
        if (merged !== null) drafts.set({ path, whole: true, start: 0, end: lines, original: next.text, text: merged });
        else drafts.set({ path, whole: true, start: 0, end: lines, original: draft.original, text: `${next.text.replace(/\n*$/, "")}\n\n${draft.text}\n` });
        draft = drafts.get(path);
      }
      // 閉じる直前の保存は届いても下書きを消せないので、内容が同じなら保存済みとして消す
      if (draft?.whole && draft.text === next.text) {
        drafts.remove(path);
        draft = undefined;
      }
      if (!fileRef.current) shown.current = draft?.whole ? draft.text : next.text;
      if (draft?.whole && draft.original !== next.text) {
        if (!fileRef.current) fileRef.current = next;
        setFile((current) => current ?? next);
        setLatest(next);
      } else {
        if (!draft?.whole && fileRef.current?.hash !== next.hash && next.text !== shown.current) accept(next);
        else {
          setLatest(null);
          setMessage("");
          setFile(next);
          fileRef.current = next;
          // 前に保存しきれなかった下書き（閉じる直前など）は、開いたら保存する
          if (draft?.whole && !timer.current) schedule();
        }
      }
    } catch {
      if (request === reading.current && !pending.current) setMessage("ノートを読み込めませんでした");
    }
  };

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const off = events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path === path)) void refresh();
    });
    const offState = events.onState((connected) => {
      if (connected) void refresh();
    });
    const beforeUnload = () => {
      if (timer.current) void save(false, true);
    };
    window.addEventListener("beforeunload", beforeUnload);
    // 反対側のエディタで書き換えた・保存したら、こちらにも反映する
    const listener = (m: LiveMsg) => {
      if (m.from === me.current) return;
      if (m.file) {
        fileRef.current = m.file;
        latestRef.current = null;
        setFile(m.file);
        setLatest(null);
        setMessage("");
      }
      if (m.text !== undefined && m.text !== shown.current) {
        shown.current = m.text;
        setExternal({ text: m.text, n: Date.now() });
      }
    };
    if (!peers.has(path)) peers.set(path, new Set());
    peers.get(path)!.add(listener);
    return () => {
      reading.current++;
      off();
      offState();
      window.removeEventListener("beforeunload", beforeUnload);
      peers.get(path)?.delete(listener);
      mounted.current = false;
      // ほかのノートやタブに切り替えたら、待たずに保存する
      if (timer.current) void save();
    };
  }, [path]);

  const change = (text: string) => {
    if (!file) return;
    shown.current = text;
    tell(path, { from: me.current, text });
    const original = drafts.get(path)?.original ?? file.text;
    drafts.set({ path, whole: true, start: 0, end: original.split("\n").length, original, text });
    if (text === original) {
      cancelTimer();
      if (latest) accept(latest);
    } else if (!latest) schedule();
  };

  const discard = () => {
    if (!file) return;
    cancelTimer();
    drafts.remove(path);
    const next = latest ?? file;
    accept(next);
    tell(path, { from: me.current, text: next.text, file: next });
  };

  const flush = () => {
    if (timer.current) void save();
  };

  return (
    <div class="note">
      {onNewWork && <button class="btn small pri note-work" onClick={onNewWork}>作業を始める</button>}
      {message && <div class="note-error" role="status">{message}</div>}
      {latest && (
        <div class="conflict">
          <div class="conflict-title">編集中にファイルが変更されました</div>
          <details>
            <summary>最新の内容を確認</summary>
            <pre>{latest.text}</pre>
          </details>
          <div class="conflict-bar">
            <button class="btn" disabled={busy} onClick={discard}>最新版を開く（編集を破棄）</button>
            <button class="btn warn" disabled={busy || !drafts.get(path)} onClick={() => void save(true)}>自分の版で上書き</button>
          </div>
        </div>
      )}
      {file && (
        <LiveEditor
          key={revision}
          path={path}
          initial={drafts.get(path)?.whole ? drafts.get(path)!.text : file.text}
          onSave={() => void save()}
          onChange={change}
          onBlur={flush}
          onOpen={onOpen}
          external={external}
        />
      )}
    </div>
  );
}
