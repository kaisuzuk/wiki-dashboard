import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { EditorView } from "@codemirror/view";
import { findState, replacement, setFind, type FindQuery } from "../markdown/find";
import { clearMatches, domMatches, paintMatches, scrollToRange } from "../domFind";

type Props = {
  /** 検索する範囲（グループの本文） */
  host: HTMLElement;
  /** 置換の行を開いて出すか（Ctrl/⌘+H） */
  replace: boolean;
  /** 開くたびに変わる（もう一度 Ctrl/⌘+F を押したら入力欄を選び直す） */
  stamp: number;
  onClose: () => void;
};

/**
 * ファイル内の検索の欄（Ctrl/⌘+F）。ライブ編集のエディタでは CodeMirror の中を検索して置換もでき、
 * 読むだけの表示では本文の文字を検索する（置換は出さない）。
 */
export function FindBar({ host, replace: replaceAsked, stamp, onClose }: Props) {
  const [text, setText] = useState(() => lastQuery.text);
  const [caseOn, setCase] = useState(() => lastQuery.case);
  const [regex, setRegex] = useState(() => lastQuery.regex);
  const [showReplace, setShowReplace] = useState(replaceAsked);
  const [repl, setRepl] = useState("");
  const [count, setCount] = useState({ current: -1, total: 0, error: false });
  const input = useRef<HTMLInputElement>(null);
  const domState = useRef<{ ranges: Range[]; current: number }>({ ranges: [], current: -1 });
  const query: FindQuery = { text, case: caseOn, regex };
  lastQuery = query;

  const editor = (): EditorView | null => {
    const el = host.querySelector<HTMLElement>(".live-editor .cm-editor");
    return el ? EditorView.findFromDOM(el) : null;
  };
  const view = editor();
  const canReplace = !!view && !view.state.readOnly;

  // 開いてすぐ打った文字も入るように、描く前にフォーカスする
  useLayoutEffect(() => {
    if (replaceAsked) setShowReplace(true);
    input.current?.focus();
    input.current?.select();
  }, [stamp]);

  const readEditor = (v: EditorView) => {
    const f = findState(v.state);
    setCount({ current: f?.current ?? -1, total: f?.matches.length ?? 0, error: !!f?.error });
  };

  /** 条件が変わったら探し直す */
  const run = (keep = true) => {
    const v = editor();
    if (v) {
      const at = v.state.selection.main.from;
      v.dispatch({ effects: setFind.of({ query: query.text ? query : null, current: 0 }) });
      const f = findState(v.state);
      if (!keep && f && f.matches.length) {
        // 今のカーソルより後ろの最初の一致から
        const i = f.matches.findIndex((m) => m.from >= at);
        v.dispatch({ effects: setFind.of({ query, current: i < 0 ? 0 : i }) });
      }
      readEditor(v);
      show(v);
      return;
    }
    const ranges = query.text ? domMatches(host, query) : [];
    domState.current = { ranges: ranges ?? [], current: ranges && ranges.length ? 0 : -1 };
    paintMatches(domState.current.ranges, domState.current.current);
    setCount({ current: domState.current.current, total: domState.current.ranges.length, error: ranges === null });
    if (domState.current.current >= 0) scrollToRange(domState.current.ranges[0]);
  };

  const show = (v: EditorView) => {
    const f = findState(v.state);
    const m = f?.matches[f.current];
    if (m) v.dispatch({ effects: EditorView.scrollIntoView(m.from, { y: "nearest", yMargin: 80 }) });
  };

  useLayoutEffect(() => run(false), [text, caseOn, regex, host]);

  // エディタで書き換えたら数え直す。読むだけの表示は中身が変わったら探し直す
  useEffect(() => {
    const v = editor();
    if (v) {
      const onFind = () => readEditor(v);
      v.dom.addEventListener("wd-find", onFind);
      return () => v.dom.removeEventListener("wd-find", onFind);
    }
    const obs = new MutationObserver((recs) => {
      if (recs.some((r) => !(r.target as Element).closest?.(".find-bar"))) run();
    });
    obs.observe(host, { subtree: true, childList: true, characterData: true });
    return () => obs.disconnect();
  }, [host, view]);

  // 閉じたら色を消す。エディタでは今の一致を選んでエディタに戻る
  useEffect(() => () => {
    const v = editor();
    if (v) {
      const f = findState(v.state);
      const m = f?.matches[f.current];
      v.dispatch({ effects: setFind.of({ query: null }), ...(m ? { selection: { anchor: m.from, head: m.to } } : {}) });
      v.focus();
    } else clearMatches();
  }, []);

  const step = (d: number) => {
    const v = editor();
    if (v) {
      const f = findState(v.state);
      if (!f || !f.matches.length) return;
      v.dispatch({ effects: setFind.of({ query, current: (f.current + d + f.matches.length) % f.matches.length }) });
      readEditor(v);
      show(v);
      return;
    }
    const s = domState.current;
    if (!s.ranges.length) return;
    s.current = (s.current + d + s.ranges.length) % s.ranges.length;
    paintMatches(s.ranges, s.current);
    setCount({ current: s.current, total: s.ranges.length, error: false });
    scrollToRange(s.ranges[s.current]);
  };

  const replaceOne = () => {
    const v = editor();
    const f = v && findState(v.state);
    const m = f?.matches[f.current];
    if (!v || !m) return;
    v.dispatch({ changes: { from: m.from, to: m.to, insert: replacement(v.state.sliceDoc(m.from, m.to), query, repl) } });
    readEditor(v);
    show(v);
  };

  const replaceAll = () => {
    const v = editor();
    const f = v && findState(v.state);
    if (!v || !f || !f.matches.length) return;
    v.dispatch({ changes: f.matches.map((m) => ({ from: m.from, to: m.to, insert: replacement(v.state.sliceDoc(m.from, m.to), query, repl) })) });
    readEditor(v);
  };

  const keys = (e: KeyboardEvent, inReplace = false) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Enter" && inReplace) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) replaceAll();
      else replaceOne();
    } else if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      step(e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1);
    }
  };

  const label = count.error ? "—" : count.total === 0 ? (text ? "0件" : "") : `${count.current + 1} / ${count.total}`;

  return (
    <div class="find-bar" role="search" onMouseDown={(e) => e.stopPropagation()}>
      {canReplace && (
        <button class={`find-toggle${showReplace ? " on" : ""}`} title="置換（Ctrl/⌘+H）" aria-label="置換" onClick={() => setShowReplace((x) => !x)}>
          {showReplace ? "⌄" : "›"}
        </button>
      )}
      <div class="find-rows">
        <div class="find-row">
          <div class={`find-field${count.error || (text && count.total === 0) ? " none" : ""}`}>
            <input ref={input} value={text} aria-label="検索" placeholder="検索" spellcheck={false}
              onInput={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => keys(e)} />
            <button class={`find-opt${caseOn ? " on" : ""}`} title="大文字と小文字を区別" aria-pressed={caseOn} onClick={() => setCase((x) => !x)}>Aa</button>
            <button class={`find-opt${regex ? " on" : ""}`} title="正規表現" aria-pressed={regex} onClick={() => setRegex((x) => !x)}>.*</button>
          </div>
          <span class="find-count">{label}</span>
          <button class="find-btn" title="前へ（Shift+Enter）" aria-label="前へ" onClick={() => step(-1)}>↑</button>
          <button class="find-btn" title="次へ（Enter）" aria-label="次へ" onClick={() => step(1)}>↓</button>
          <button class="find-btn" title="閉じる（Esc）" aria-label="閉じる" onClick={onClose}>×</button>
        </div>
        {canReplace && showReplace && (
          <div class="find-row">
            <div class="find-field">
              <input value={repl} aria-label="置換" placeholder="置換" spellcheck={false}
                onInput={(e) => setRepl(e.currentTarget.value)} onKeyDown={(e) => keys(e, true)} />
            </div>
            <button class="find-btn wide" title="置換（Enter）" onClick={replaceOne}>置換</button>
            <button class="find-btn wide" title="すべて置換（Ctrl/⌘+Enter）" onClick={replaceAll}>すべて</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 次に開いたときも同じ条件から */
let lastQuery: FindQuery = { text: "", case: false, regex: false };
