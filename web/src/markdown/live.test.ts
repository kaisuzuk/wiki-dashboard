import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { liveMarkdown } from "./live";

const DOC = "# 見出し\n\n文章 **強調** と [リンク](a.md)\n\n- 行1\n- [ ] タスク\n\n| a | b |\n|---|---|\n| 1 | 2 |";

function create(doc = DOC) {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), liveMarkdown("note.md", () => {})] });
}

function focusAt(state: EditorState, pos: number) {
  return state.update({
    selection: { anchor: pos },
    effects: state.facet(EditorView.focusChangeEffect).flatMap((effect) => effect(state, true) ?? []),
  }).state;
}

/** 隠す（置き換える）範囲・薄く出す範囲・行に付くクラス */
function inspect(state: EditorState) {
  const hidden: string[] = [];
  const faint: string[] = [];
  const lines: string[] = [];
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === "function") continue;
    source.between(0, state.doc.length, (from, to, deco) => {
      const spec = deco.spec as { class?: string; widget?: unknown };
      if (from === to && spec.class) lines.push(`${state.doc.lineAt(from).number}:${spec.class}`);
      else if (spec.class === "cm-live-mark") faint.push(state.sliceDoc(from, to));
      else if (!spec.class) hidden.push(state.sliceDoc(from, to));
    });
  }
  return { hidden, faint, lines };
}

describe("Markdownのライブプレビュー（Obsidian と同じ形）", () => {
  it("カーソルがなければ記号を隠し、表は整形表示にする", () => {
    const { hidden, lines } = inspect(create());
    expect(hidden).toEqual(expect.arrayContaining(["# ", "**", "[", "]", "(", "a.md", ")", "-", "- ", "[ ]"]));
    expect(hidden.some((h) => h.startsWith("| a | b |"))).toBe(true);
    expect(lines).toContain("1:cm-live-h1");
  });

  it("カーソルのある行は記号を薄く出すだけで、見出しの行のクラスは変えない", () => {
    const state = create();
    const active = focusAt(state, 3);
    const { hidden, faint, lines } = inspect(active);
    expect(faint).toContain("#");
    expect(hidden).not.toContain("# ");
    // 見出しの大きさはカーソルがあってもなくても同じ行のクラスで決まる
    expect(lines).toContain("1:cm-live-h1");
    expect(inspect(state).lines).toEqual(lines.filter((l) => !l.includes("tablesrc")));
  });

  it("インラインの書式は、カーソルがその範囲にあるときだけ記号を出す", () => {
    const state = create();
    const line = state.doc.line(3);
    const inBold = focusAt(state, line.from + 5);
    expect(inspect(inBold).faint).toEqual(expect.arrayContaining(["**"]));
    expect(inspect(inBold).hidden).toEqual(expect.arrayContaining(["a.md"]));
    const inLink = focusAt(state, line.to - 2);
    expect(inspect(inLink).faint).toEqual(expect.arrayContaining(["a.md"]));
    expect(inspect(inLink).hidden).toEqual(expect.arrayContaining(["**"]));
  });

  it("表の中にカーソルを置くと原文で編集でき、変更後の内容で表示し直す", () => {
    const state = create();
    const table = state.doc.line(8);
    const active = focusAt(state, table.from + 2);
    expect(inspect(active).hidden.some((h) => h.startsWith("| a"))).toBe(false);
    const changed = active.update({ changes: { from: state.doc.length, insert: "\n| 3 | 4 |" }, selection: { anchor: 0 } }).state;
    expect(inspect(changed).hidden.some((h) => h.includes("| 3 | 4 |"))).toBe(true);
  });
});
