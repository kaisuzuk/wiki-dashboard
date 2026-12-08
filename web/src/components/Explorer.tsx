import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, FileOpError, parentDir, type Entry } from "../api";
import { events } from "../events";
import { useGitStatus } from "../gitStatus";
import { drafts } from "../drafts";
import type { DiffSpec } from "../api";
import { baseRange, join, label, moved, nameError, revert, under, undoStack, withExt, type FileOp } from "../fileOps";
import { isMac } from "../tabKeys";
import { FileHistory } from "./FileHistory";
import { KIND } from "./GitPanel";

type Props = {
  activePath: string | null;
  activeTab: string | null;
  onOpen: (path: string) => void;
  onDiff: (spec: DiffSpec) => void;
  /** ファイル・フォルダーの名前を変えた・消したとき（開いているタブを付け替える・閉じる） */
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
};

/** 名前の欄：新しいファイル・フォルダー（dir の中に作る）か、名前の変更 */
type Edit = { mode: "file" | "dir"; dir: string } | { mode: "rename"; entry: Entry };
type Menu = { x: number; y: number; entry: Entry | null };
type Note = { text: string; warn?: boolean; undo?: boolean };

const DRAG = "application/x-wikidash-path";
const ERRORS: Record<string, string> = {
  exists: "同じ名前のものがすでにあります",
  bad_path: "その名前・場所は使えません",
  not_found: "見つかりません（ほかで変わったかもしれません）",
};
const errText = (e: unknown) => (e instanceof FileOpError ? ERRORS[e.code] : undefined) ?? "操作できませんでした";

/** フォルダーは開いたときに中身を読み込む。追加・削除の通知でそのフォルダーだけ読み直す。 */
export function Explorer({ activePath, activeTab, onOpen, onDiff, onRenamed, onDeleted }: Props) {
  const git = useGitStatus();
  const [draftPaths, setDraftPaths] = useState(() => new Set(drafts.all().map((d) => d.path)));
  useEffect(() => drafts.on(() => setDraftPaths(new Set(drafts.all().map((d) => d.path)))), []);
  const marks = new Map((git?.changes ?? []).map((c) => [c.path, c.kind] as const));
  const dirty = (dir: string) => [...marks.keys(), ...draftPaths].some((p) => p.startsWith(`${dir}/`));
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));
  const [sel, setSel] = useState<string | null>(activePath);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activePath) setSel(activePath);
  }, [activePath]);

  const load = useCallback(async (dir: string) => {
    try {
      const res = await api.tree(dir);
      setChildren((c) => ({ ...c, [dir]: res.entries }));
    } catch {
      setChildren((c) => {
        const next = { ...c };
        delete next[dir];
        return next;
      });
    }
  }, []);

  useEffect(() => {
    load("");
  }, [load]);

  /** 名前を変えた・戻したあと、その場所と中の開いているフォルダーを読み直す */
  const reload = (path: string, from?: string) => {
    load(parentDir(path));
    if (from !== undefined && parentDir(from) !== parentDir(path)) load(parentDir(from));
    setOpen((o) => {
      o.forEach((d) => under(d, path) && load(d));
      return o;
    });
  };

  useEffect(
    () =>
      events.on((ev) => {
        if (ev.type !== "files") return;
        const dirs = new Set(ev.changes.filter((c) => c.kind !== "modified").map((c) => parentDir(c.path)));
        dirs.forEach((d) => {
          if (d === "" || children[d]) load(d);
        });
      }),
    [children, load],
  );

  const expand = (dir: string) => {
    setOpen((o) => (o.has(dir) ? o : new Set(o).add(dir)));
    if (!children[dir]) load(dir);
  };

  const toggle = (dir: string) => {
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        if (!children[dir]) load(dir);
      }
      return next;
    });
  };

  /** 見えている行（上から順） */
  const visible = (dir = ""): Entry[] =>
    (children[dir] ?? []).flatMap((e) => (e.kind === "dir" && open.has(e.path) ? [e, ...visible(e.path)] : [e]));
  const entryOf = (path: string | null) => (path ? visible().find((e) => e.path === path) ?? null : null);
  /** 新しく作る場所：選んでいるフォルダーか、選んでいるファイルのフォルダー */
  const targetDir = (e: Entry | null) => (!e ? "" : e.kind === "dir" ? e.path : parentDir(e.path));

  const focusTree = () => treeRef.current?.focus({ preventScroll: true });

  // --- 操作 ---
  const fx = {
    renamed: (from: string, to: string) => {
      drafts.move(from, to);
      setOpen((o) => new Set([...o].map((p) => moved(p, from, to))));
      setSel((s) => (s ? moved(s, from, to) : s));
      onRenamed(from, to);
    },
    deleted: (path: string) => {
      setOpen((o) => new Set([...o].filter((p) => !under(p, path))));
      onDeleted(path);
    },
  };

  const done = (op: FileOp, text: string) => {
    undoStack.push(op);
    setNote({ text, undo: true });
  };

  const startNew = (mode: "file" | "dir", e: Entry | null = entryOf(sel)) => {
    const dir = targetDir(e);
    if (dir) expand(dir);
    setMenu(null);
    setEdit({ mode, dir });
  };

  const startRename = (e: Entry | null = entryOf(sel)) => {
    setMenu(null);
    if (e) setEdit({ mode: "rename", entry: e });
  };

  const submit = async (value: string) => {
    const ed = edit;
    if (!ed) return;
    setEdit(null);
    focusTree();
    const v = value.trim().replace(/^\/+|\/+$/g, "");
    if (!v) return;
    try {
      if (ed.mode === "rename") {
        const from = ed.entry.path;
        const to = join(parentDir(from), v);
        if (to === from) return;
        fx.renamed(from, to);
        let res;
        try {
          res = await api.renameFile(from, to);
        } catch (e) {
          fx.renamed(to, from);
          throw e;
        }
        const n = res.links.reduce((a, l) => a + l.count, 0);
        reload(res.path, from);
        setSel(res.path);
        done({ t: "rename", from, to: res.path }, `名前を「${label(res.path)}」に変えました${n ? `（リンク ${n}件を書き換え）` : ""}`);
      } else {
        const path = join(ed.dir, ed.mode === "file" ? withExt(v) : v);
        const res = await api.createFile(path, ed.mode);
        for (let d = parentDir(res.path); d; d = parentDir(d)) expand(d);
        load(parentDir(res.path));
        setSel(res.path);
        done({ t: "create", path: res.path, kind: ed.mode }, `「${label(res.path)}」を作りました`);
        if (ed.mode === "file") onOpen(res.path);
        else expand(res.path);
      }
    } catch (e) {
      setNote({ text: errText(e), warn: true });
    }
  };

  const remove = async (e: Entry | null = entryOf(sel)) => {
    setMenu(null);
    if (!e) return;
    const rows = visible();
    const i = rows.findIndex((r) => r.path === e.path);
    try {
      const res = await api.deleteFile(e.path);
      fx.deleted(e.path);
      const rest = rows.filter((r) => !under(r.path, e.path));
      setSel(rest[Math.min(i, rest.length - 1)]?.path ?? null);
      done({ t: "delete", id: res.id, path: res.path, kind: res.kind }, `「${e.name}」を削除しました`);
    } catch (err) {
      setNote({ text: errText(err), warn: true });
    }
  };

  const undo = async () => {
    const op = undoStack.pop();
    if (!op) return;
    try {
      const at = await revert(op, fx);
      if (at) {
        for (let d = parentDir(at); d; d = parentDir(d)) expand(d);
        reload(at, op.t === "rename" ? op.to : undefined);
        setSel(at);
      }
      setNote(undoStack.peek() ? { text: "元に戻しました", undo: true } : { text: "元に戻しました" });
    } catch (e) {
      setNote({ text: errText(e), warn: true });
    }
  };

  const moveTo = async (from: string, dir: string) => {
    const to = join(dir, label(from));
    if (parentDir(from) === dir || under(dir, from)) return;
    fx.renamed(from, to);
    try {
      const res = await api.renameFile(from, to);
      const n = res.links.reduce((a, l) => a + l.count, 0);
      reload(res.path, from);
      expand(dir);
      setSel(res.path);
      done({ t: "rename", from, to: res.path }, `「${label(from)}」を${dir ? `「${label(dir)}」` : "いちばん上"}に移しました${n ? `（リンク ${n}件を書き換え）` : ""}`);
    } catch (e) {
      fx.renamed(to, from);
      setNote({ text: errText(e), warn: true });
    }
  };

  const copyPath = (e: Entry | null) => {
    setMenu(null);
    if (e) void navigator.clipboard?.writeText(e.path);
  };

  // --- キー（エクスプローラーにフォーカスがあるとき。VS Code と同じ） ---
  const onKey = (ev: KeyboardEvent) => {
    if (edit || ev.target !== treeRef.current) return;
    const mod = isMac() ? ev.metaKey : ev.ctrlKey;
    const rows = visible();
    const i = rows.findIndex((r) => r.path === sel);
    const cur = rows[i] ?? null;
    const go = (j: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (r) setSel(r.path);
    };
    let handled = true;
    if (ev.key === "F2" || (isMac() && ev.key === "Enter" && !mod)) startRename(cur);
    else if (ev.key === "Delete" || (isMac() && mod && ev.key === "Backspace")) void remove(cur);
    else if (mod && !ev.shiftKey && ev.key.toLowerCase() === "z") void undo();
    else if (ev.key === "ArrowDown") go(i + 1);
    else if (ev.key === "ArrowUp") go(i < 0 ? rows.length - 1 : i - 1);
    else if (ev.key === "Home") go(0);
    else if (ev.key === "End") go(rows.length - 1);
    else if (ev.key === "ArrowRight" && cur?.kind === "dir") {
      if (open.has(cur.path)) go(i + 1);
      else expand(cur.path);
    } else if (ev.key === "ArrowLeft" && cur) {
      if (cur.kind === "dir" && open.has(cur.path)) toggle(cur.path);
      else if (parentDir(cur.path)) setSel(parentDir(cur.path));
    } else if ((ev.key === "Enter" || (isMac() && mod && ev.key === "ArrowDown")) && cur) {
      if (cur.kind === "dir") toggle(cur.path);
      else onOpen(cur.path);
    } else if (ev.key === " " && cur) {
      if (cur.kind === "dir") toggle(cur.path);
      else onOpen(cur.path);
    } else if (ev.key === "Escape") setNote(null);
    else handled = false;
    if (handled) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  // 選んだ行を見えるところへ
  useEffect(() => {
    if (!sel) return;
    treeRef.current?.querySelector(`[data-path="${CSS.escape(sel)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  // メニューの外を押す・Esc で閉じる
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e.type === "mousedown" && (e.target as HTMLElement).closest?.(".ctx-menu")) return;
      setMenu(null);
    };
    window.addEventListener("mousedown", close, true);
    window.addEventListener("keydown", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // --- ドラッグで移す ---
  const dragProps = (e: Entry) => ({
    draggable: !edit,
    onDragStart: (ev: DragEvent) => {
      ev.dataTransfer?.setData(DRAG, e.path);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setDropDir(null),
  });
  const dropProps = (dir: string) => ({
    onDragOver: (ev: DragEvent) => {
      if (!ev.dataTransfer?.types.includes(DRAG)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer.dropEffect = "move";
      if (dropDir !== dir) setDropDir(dir);
    },
    onDrop: (ev: DragEvent) => {
      const from = ev.dataTransfer?.getData(DRAG);
      setDropDir(null);
      if (!from) return;
      ev.preventDefault();
      ev.stopPropagation();
      void moveTo(from, dir);
    },
  });

  const nameInput = (depth: number, initial: string, siblings: string[], self?: string, icon = "") => (
    <NameInput
      key="edit"
      depth={depth}
      initial={initial}
      icon={icon}
      check={(v) => nameError(edit?.mode === "file" ? withExt(v) : v, siblings, self)}
      onSubmit={submit}
      onCancel={() => {
        setEdit(null);
        focusTree();
      }}
    />
  );

  const renderDir = (dir: string, depth: number): preact.JSX.Element[] => {
    const list = children[dir] ?? [];
    const names = list.map((e) => e.name);
    const rows = list.flatMap((e) => {
      const isOpen = open.has(e.path);
      if (edit?.mode === "rename" && edit.entry.path === e.path) {
        const input = nameInput(depth, e.name, names, e.name, e.kind === "dir" ? (isOpen ? "⌄" : "›") : "");
        return e.kind === "dir" && isOpen ? [input, ...renderDir(e.path, depth + 1)] : [input];
      }
      const row = (
        <div
          key={e.path}
          data-path={e.path}
          class={`tree-row${e.path === activePath ? " active" : ""}${e.path === sel ? " sel" : ""}${dropDir === e.path ? " drop" : ""}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={e.path}
          onClick={() => {
            setSel(e.path);
            if (e.kind === "dir") toggle(e.path);
            else onOpen(e.path);
          }}
          onContextMenu={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            setSel(e.path);
            focusTree();
            setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
          }}
          {...dragProps(e)}
          {...(e.kind === "dir" ? dropProps(e.path) : dropProps(dir))}
        >
          <span class="tree-twisty">{e.kind === "dir" ? (isOpen ? "⌄" : "›") : ""}</span>
          <span class="tree-name">{e.name}</span>
          {e.kind === "dir" && dirty(e.path) && <span class="tree-dot" title="中に変更あり">•</span>}
          <span class="fill" />
          {draftPaths.has(e.path) && <span class="tree-mark draft" title="未保存の編集あり">●</span>}
          {e.kind === "file" && marks.has(e.path) && (
            <span class={`tree-mark ${marks.get(e.path)}`} title={`コミットしていない${KIND[marks.get(e.path)!].label}`}>
              {KIND[marks.get(e.path)!].mark}
            </span>
          )}
        </div>
      );
      return e.kind === "dir" && isOpen ? [row, ...renderDir(e.path, depth + 1)] : [row];
    });
    if (edit && edit.mode !== "rename" && edit.dir === dir) rows.unshift(nameInput(depth, "", names, undefined, edit.mode === "dir" ? "›" : ""));
    return rows;
  };

  const m = menu;
  const key = (win: string, mac: string) => (isMac() ? mac : win);

  return (
    <div class="explorer">
      <div class="pane-title explorer-title">
        <span>エクスプローラー</span>
        <span class="fill" />
        <button class="icon-btn" title="新しいファイル" onClick={() => startNew("file")}>
          <svg viewBox="0 0 16 16" width="15" height="15"><path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4.5M9.5 1.5 13 5v3.5M9.5 1.5V5H13M12 10.5v4M10 12.5h4" fill="none" stroke="currentColor" stroke-width="1.1" /></svg>
        </button>
        <button class="icon-btn" title="新しいフォルダー" onClick={() => startNew("dir")}>
          <svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 13.5H2.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v3M12 9.5v5M9.5 12h5" fill="none" stroke="currentColor" stroke-width="1.1" /></svg>
        </button>
        <button class="icon-btn" title="フォルダーをすべて閉じる" onClick={() => setOpen(new Set([""]))}>
          <svg viewBox="0 0 16 16" width="15" height="15"><path d="M4.5 4.5h9v9h-9zM2.5 11.5v-9h9M7 9h4" fill="none" stroke="currentColor" stroke-width="1.1" /></svg>
        </button>
      </div>
      <div
        class={`tree${dropDir === "" ? " drop" : ""}`}
        ref={treeRef}
        tabIndex={0}
        onKeyDown={onKey}
        onContextMenu={(ev) => {
          ev.preventDefault();
          setSel(null);
          setMenu({ x: ev.clientX, y: ev.clientY, entry: null });
        }}
        {...dropProps("")}
      >
        {renderDir("", 0)}
      </div>
      {note && (
        <div class={`tree-note${note.warn ? " warn" : ""}`} role="status">
          <span class="tree-note-text" title={note.text}>{note.text}</span>
          {note.undo && undoStack.peek() && (
            <button class="link-btn" title={`元に戻す（${key("Ctrl+Z", "⌘Z")}）`} onClick={() => void undo()}>元に戻す</button>
          )}
          <button class="icon-btn" title="閉じる" onClick={() => setNote(null)}>×</button>
        </div>
      )}
      {m && (
        <div class="ctx-menu" style={{ left: `${m.x}px`, top: `${m.y}px` }} role="menu">
          <button role="menuitem" onClick={() => startNew("file", m.entry)}>新しいファイル…</button>
          <button role="menuitem" onClick={() => startNew("dir", m.entry)}>新しいフォルダー…</button>
          {m.entry && (
            <>
              <hr />
              <button role="menuitem" onClick={() => copyPath(m.entry)}>パスをコピー</button>
              <hr />
              <button role="menuitem" onClick={() => startRename(m.entry)}>名前の変更…<kbd>{key("F2", "↩")}</kbd></button>
              <button role="menuitem" onClick={() => void remove(m.entry)}>削除<kbd>{key("Delete", "⌘⌫")}</kbd></button>
            </>
          )}
          {undoStack.peek() && (
            <>
              <hr />
              <button role="menuitem" onClick={() => { setMenu(null); void undo(); }}>元に戻す<kbd>{key("Ctrl+Z", "⌘Z")}</kbd></button>
            </>
          )}
        </div>
      )}
      {activePath && git?.enabled && <FileHistory path={activePath} onDiff={onDiff} active={activeTab?.startsWith("diff:") ? activeTab.slice(5) : null} />}
    </div>
  );
}

/** ツリーの中の名前の欄。Enter か欄の外を押すと決め、Esc でやめる */
function NameInput({ depth, initial, icon, check, onSubmit, onCancel }: {
  depth: number; initial: string; icon: string; check: (v: string) => string | null; onSubmit: (v: string) => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const finished = useRef(false);
  const error = value.trim() && value !== initial ? check(value) : null;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(...baseRange(initial));
    el.scrollIntoView({ block: "nearest" });
  }, []);
  const finish = (ok: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (ok && value.trim() && value !== initial && !check(value)) onSubmit(value);
    else onCancel();
  };
  return (
    <div class="tree-row tree-edit" style={{ paddingLeft: `${8 + depth * 14}px` }}>
      <span class="tree-twisty">{icon}</span>
      <div class="tree-edit-box">
        <input
          ref={ref}
          class={error ? "bad" : ""}
          value={value}
          spellcheck={false}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              if (!error) finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finish(false);
            }
          }}
          onBlur={() => finish(true)}
        />
        {error && <div class="tree-edit-error">{error}</div>}
      </div>
    </div>
  );
}
