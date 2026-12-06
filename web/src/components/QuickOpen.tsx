import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { fuzzy, recent, searchApi, type FuzzyHit } from "../search";

type Props = {
  /** "wiki" か子セッションの id */
  session: string;
  onOpen: (path: string) => void;
  onClose: () => void;
};

/** 一致した文字を青の太字にする */
function marked(text: string, marks: number[]) {
  if (!marks.length) return text;
  const set = new Set(marks);
  const out = [];
  let buf = "";
  let on = false;
  for (let i = 0; i <= text.length; i++) {
    const hit = set.has(i);
    if (i === text.length || hit !== on) {
      if (buf) out.push(on ? <b key={i}>{buf}</b> : buf);
      buf = "";
      on = hit;
    }
    if (i < text.length) buf += text[i];
  }
  return out;
}

/** ファイル名で開く（Ctrl/⌘+P）。上の中央に入力欄と候補を出す。空のときは最近開いたノート */
export function QuickOpen({ session, onOpen, onClose }: Props) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // 開いたら入力欄へ（ほかの欄がフォーカスを持っていても取り直す）
  useLayoutEffect(() => {
    input.current?.focus();
    const f = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(f);
  }, []);

  useEffect(() => {
    let live = true;
    searchApi.files(session).then((f) => live && setFiles(f), () => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [session]);

  // 外を押したら閉じる
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", down, true);
    return () => document.removeEventListener("mousedown", down, true);
  }, []);

  const items: FuzzyHit[] = useMemo(() => {
    if (!files) return [];
    if (!query.trim()) {
      const have = new Set(files);
      return recent.get(session).filter((p) => have.has(p)).slice(0, 20).map((path) => ({ path, score: 0, nameMarks: [], dirMarks: [] }));
    }
    return fuzzy(files, query);
  }, [files, query, session]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    list.current?.querySelector(".qo-item.on")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const pick = (i: number) => {
    const it = items[i];
    if (!it) return;
    onClose();
    onOpen(it.path);
  };

  return (
    <div class="quick-open" ref={box} role="dialog" aria-label="ファイル名で開く">
      <input ref={input} value={query} placeholder="ファイル名で検索" spellcheck={false} aria-label="ファイル名"
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (items.length) setSel((s) => (s + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(sel);
          }
        }} />
      {items.length > 0 && (
        <ul class="qo-list" ref={list} role="listbox">
          {items.map((it, i) => {
            const cut = it.path.lastIndexOf("/") + 1;
            return (
              <li key={it.path} class={`qo-item${i === sel ? " on" : ""}`} role="option" aria-selected={i === sel}
                onMouseMove={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)} title={it.path}>
                <span class="qo-name">{marked(it.path.slice(cut), it.nameMarks)}</span>
                <span class="qo-dir">{marked(it.path.slice(0, Math.max(0, cut - 1)), it.dirMarks)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {files !== null && query.trim() && items.length === 0 && <div class="qo-none">見つかりません</div>}
    </div>
  );
}
