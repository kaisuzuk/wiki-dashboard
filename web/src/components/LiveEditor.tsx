import { useLayoutEffect, useRef } from "preact/hooks";
import { Annotation, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter } from "@lezer/highlight";
import { liveMarkdown } from "../markdown/live";
import { headingLine } from "../markdown/blocks";
import { findExtension, revealLine } from "../markdown/find";
import { onReveal, takeReveal } from "../search";

type Props = {
  path: string;
  initial: string;
  /** Ctrl/⌘+S・Ctrl/⌘+Enter：すぐ保存する */
  onSave: () => void;
  /** 書き換えるたびに呼ぶ（未保存の編集として覚え、自動保存を待つ） */
  onChange: (text: string) => void;
  /** エディタからフォーカスが外れたとき */
  onBlur: () => void;
  onOpen: (path: string) => void;
  /** ほかのエディタ（分割した反対側の同じノート）で変わった内容。カーソルの位置は保つ */
  external?: { text: string; n: number } | null;
};

/** ほかのエディタからの書き換え（onChange を呼ばない） */
const fromOutside = Annotation.define<boolean>();

/** ノート全体をライブプレビューで編集する CodeMirror。保存は呼び出し側が自動で行う。 */
export function LiveEditor({ path, initial, onSave, onChange, onBlur, onOpen, external }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const handlers = useRef({ onSave, onChange, onBlur, onOpen });
  handlers.current = { onSave, onChange, onBlur, onOpen };

  useLayoutEffect(() => {
    const save = () => {
      handlers.current.onSave();
      return true;
    };
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          keymap.of([
            { key: "Mod-Enter", run: save },
            { key: "Mod-s", run: save, preventDefault: true },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          markdown({ base: markdownLanguage, codeLanguages: languages }), // コードブロックは言語に合わせて色を付ける
          syntaxHighlighting(classHighlighter),
          EditorView.lineWrapping,
          liveMarkdown(path, (p) => handlers.current.onOpen(p)),
          findExtension(),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(fromOutside))) handlers.current.onChange(u.state.doc.toString());
            if (u.focusChanged && !u.view.hasFocus) handlers.current.onBlur();
          }),
        ],
      }),
    });
    view.current = v;
    // 全文検索の結果から開いたときは、その行へスクロールして色を付ける
    const goto = () => {
      const r = takeReveal(path);
      const line = r?.heading ? headingLine(v.state.doc.toString(), r.heading)?.line : r?.line;
      if (line) requestAnimationFrame(() => revealLine(v, line));
    };
    goto();
    const off = onReveal(goto);
    return () => {
      off();
      v.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const v = view.current;
    if (!v || !external) return;
    const now = v.state.doc.toString();
    const next = external.text;
    if (now === next) return;
    // 前後の同じ部分を除いた範囲だけを入れ替える（カーソルは CodeMirror が位置を合わせる）
    let a = 0;
    while (a < now.length && a < next.length && now[a] === next[a]) a++;
    let b = 0;
    while (b < now.length - a && b < next.length - a && now[now.length - 1 - b] === next[next.length - 1 - b]) b++;
    v.dispatch({ changes: { from: a, to: now.length - b, insert: next.slice(a, next.length - b) }, annotations: fromOutside.of(true) });
  }, [external]);

  return <div ref={host} class="live-editor" />;
}
