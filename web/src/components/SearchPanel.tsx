import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { reveal, searchApi, SearchFailed, type SearchQuery, type SearchResult } from "../search";

type Props = {
  /** "wiki" か子セッションの id（検索の範囲はそのセッションのフォルダー） */
  session: string;
  /** 開くたびに変わる（Ctrl/⌘+Shift+F でもう一度押したら入力欄を選び直す） */
  stamp: number;
  onOpen: (path: string) => void;
};

/** セッションごとに、入れた条件と結果を覚える（パネルを切り替えても残す） */
const memory = new Map<string, { q: SearchQuery; result: SearchResult | null; closed: string[] }>();

function highlight(text: string, ranges: [number, number][]) {
  const out = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  out.push(text.slice(at));
  return out;
}

/** 全文検索（Ctrl/⌘+Shift+F）。打つそばから少し間をおいて検索し、ファイルごとに一致した行を出す */
export function SearchPanel({ session, stamp, onOpen }: Props) {
  const saved = memory.get(session);
  const [q, setQ] = useState<SearchQuery>(saved?.q ?? { q: "", case: false, regex: false, dir: "" });
  const [result, setResult] = useState<SearchResult | null>(saved?.result ?? null);
  const [closed, setClosed] = useState<string[]>(saved?.closed ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // 開いてすぐ打った文字も入るように、描く前にフォーカスする
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [stamp]);

  useEffect(() => {
    memory.set(session, { q, result, closed });
  }, [session, q, result, closed]);

  useEffect(() => {
    if (!q.q) {
      setResult(null);
      setError("");
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setBusy(true);
      searchApi.search(session, q, ctl.signal).then(
        (r) => {
          setResult(r);
          setError("");
          setClosed([]);
        },
        (e) => {
          if (ctl.signal.aborted) return;
          setResult(null);
          setError(e instanceof SearchFailed ? e.message : "検索できませんでした");
        },
      ).finally(() => !ctl.signal.aborted && setBusy(false));
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [session, q.q, q.case, q.regex, q.dir]);

  const set = (p: Partial<SearchQuery>) => setQ((x) => ({ ...x, ...p }));
  const toggle = (path: string) => setClosed((c) => (c.includes(path) ? c.filter((x) => x !== path) : [...c, path]));

  return (
    <div class="explorer search-panel">
      <div class="pane-title">検索</div>
      <div class="search-inputs">
        <div class="find-field">
          <input ref={input} value={q.q} placeholder="検索" aria-label="全文検索" spellcheck={false} onInput={(e) => set({ q: e.currentTarget.value })} />
          <button class={`find-opt${q.case ? " on" : ""}`} title="大文字と小文字を区別" aria-pressed={q.case} onClick={() => set({ case: !q.case })}>Aa</button>
          <button class={`find-opt${q.regex ? " on" : ""}`} title="正規表現" aria-pressed={q.regex} onClick={() => set({ regex: !q.regex })}>.*</button>
        </div>
        <div class="find-field">
          <input value={q.dir} placeholder="対象フォルダー" aria-label="対象フォルダー" spellcheck={false} onInput={(e) => set({ dir: e.currentTarget.value })} />
        </div>
      </div>
      {error && <div class="search-summary warn">{error}</div>}
      {!error && result && q.q && (
        <div class={`search-summary${result.truncated ? " warn" : ""}`}>
          {result.matches}件・{result.files}ファイル{result.truncated ? "（多いため途中まで）" : ""}{busy ? " …" : ""}
        </div>
      )}
      <div class="search-results">
        {result && q.q && result.results.map((f) => {
          const cut = f.path.lastIndexOf("/") + 1;
          const open = !closed.includes(f.path);
          return (
            <div class="sr-file" key={f.path}>
              <button class="sr-head" onClick={() => toggle(f.path)} title={f.path}>
                <span class="sr-caret">{open ? "⌄" : "›"}</span>
                <span class="sr-name">{f.path.slice(cut)}</span>
                <span class="sr-dir">{f.path.slice(0, Math.max(0, cut - 1))}</span>
                <span class="sr-count">{f.count}</span>
              </button>
              {open && f.matches.map((m) => (
                <button class="sr-line" key={m.line} title={`${m.line} 行目`} onClick={() => {
                  onOpen(f.path);
                  reveal(f.path, m.line, m.text);
                }}>
                  {highlight(m.text, m.ranges)}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
