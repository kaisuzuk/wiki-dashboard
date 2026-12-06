import { StateEffect, StateField, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";

/**
 * エディタの中の検索（Ctrl/⌘+F）。一致は黄色、今の位置は橙で示す。
 * 検索の欄（FindBar）が setFind で条件と今の位置を渡し、一致が変わるとエディタの DOM に "wd-find" を知らせる。
 */
export type FindQuery = { text: string; case: boolean; regex: boolean };
export type Match = { from: number; to: number };
type FindState = { query: FindQuery | null; matches: Match[]; current: number; error: boolean };

export const setFind = StateEffect.define<{ query: FindQuery | null; current?: number }>();
export const flashLine = StateEffect.define<number | null>();

const MAX = 5000;

/** 条件から正規表現を作る（作れなければ null） */
export function toRegExp(q: FindQuery): RegExp | null {
  if (!q.text) return null;
  try {
    return new RegExp(q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), q.case ? "gu" : "giu");
  } catch {
    return null;
  }
}

/** 全文の中の一致（空の一致は数えない） */
export function findAll(text: string, q: FindQuery): Match[] | null {
  const re = toRegExp(q);
  if (!re) return q.text ? null : [];
  const out: Match[] = [];
  for (const m of text.matchAll(re)) {
    if (m[0].length === 0) continue;
    out.push({ from: m.index!, to: m.index! + m[0].length });
    if (out.length >= MAX) break;
  }
  return out;
}

/** 置き換える文字（正規表現のときは $1 などを使える） */
export function replacement(matched: string, q: FindQuery, replace: string): string {
  if (!q.regex) return replace;
  const re = toRegExp({ ...q });
  if (!re) return replace;
  return matched.replace(new RegExp(re.source, re.flags.replace("g", "")), replace);
}

function compute(doc: Text, query: FindQuery | null, current: number): FindState {
  if (!query || !query.text) return { query, matches: [], current: -1, error: false };
  const matches = findAll(doc.toString(), query);
  if (!matches) return { query, matches: [], current: -1, error: true };
  return { query, matches, current: matches.length ? Math.max(0, Math.min(current, matches.length - 1)) : -1, error: false };
}

export const findField = StateField.define<FindState>({
  create: () => ({ query: null, matches: [], current: -1, error: false }),
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) if (e.is(setFind)) next = compute(tr.state.doc, e.value.query, e.value.current ?? value.current);
    if (next === value && tr.docChanged && value.query) {
      // 書き換えたら数え直し、今の位置はなるべく同じ場所に
      const at = value.matches[value.current] ? tr.changes.mapPos(value.matches[value.current].from) : 0;
      const re = compute(tr.state.doc, value.query, 0);
      const i = re.matches.findIndex((m) => m.from >= at);
      next = { ...re, current: re.matches.length ? (i < 0 ? 0 : i) : -1 };
    }
    return next;
  },
});

const matchMark = Decoration.mark({ class: "cm-find-match" });
const currentMark = Decoration.mark({ class: "cm-find-match cm-find-current" });
const flashDeco = Decoration.line({ class: "cm-find-flash" });

const flashField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(flashLine)) return e.value;
    return value === null ? null : tr.changes.mapPos(value);
  },
});

function decorations(state: EditorState): DecorationSet {
  const f = state.field(findField);
  const ranges = f.matches.map((m, i) => (i === f.current ? currentMark : matchMark).range(m.from, m.to));
  const flash = state.field(flashField);
  if (flash !== null && flash <= state.doc.length) ranges.push(flashDeco.range(state.doc.lineAt(flash).from));
  return Decoration.set(ranges, true);
}

/** 一致が変わったら検索の欄に知らせる */
const notify = ViewPlugin.fromClass(class {
  constructor(readonly view: EditorView) {}
  update(u: { startState: EditorState; state: EditorState }) {
    if (u.startState.field(findField) !== u.state.field(findField)) {
      this.view.dom.dispatchEvent(new CustomEvent("wd-find"));
    }
  }
});

export function findExtension(): Extension {
  return [findField, flashField, EditorView.decorations.compute([findField, flashField], decorations), notify];
}

export const findState = (state: EditorState) => state.field(findField, false) ?? null;

/** 行へスクロールして、しばらく色を付ける */
export function revealLine(view: EditorView, line: number) {
  const n = Math.max(1, Math.min(line, view.state.doc.lines));
  const pos = view.state.doc.line(n).from;
  view.dispatch({ effects: [flashLine.of(pos), EditorView.scrollIntoView(pos, { y: "center" })], selection: { anchor: pos } });
  setTimeout(() => {
    if (view.state.field(flashField, false) !== null) view.dispatch({ effects: flashLine.of(null) });
  }, 1600);
}
