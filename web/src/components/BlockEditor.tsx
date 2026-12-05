import { useLayoutEffect, useRef } from "preact/hooks";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";

type Props = {
  initial: string;
  busy: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  /** 書き換えるたびに呼ぶ（未保存の編集として覚える） */
  onChange?: (text: string) => void;
};

/** 1つのブロックを Markdown のまま編集する。Ctrl/⌘+Enter で保存、Esc で取り消し。 */
export function BlockEditor({ initial, busy, onSave, onCancel, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const handlers = useRef({ onSave, onCancel, onChange });
  handlers.current = { onSave, onCancel, onChange };

  useLayoutEffect(() => {
    const save = () => {
      handlers.current.onSave(view.current!.state.doc.toString());
      return true;
    };
    const cancel = () => {
      handlers.current.onCancel();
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
            { key: "Escape", run: cancel },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          markdown(),
          syntaxHighlighting(defaultHighlightStyle),
          EditorView.lineWrapping,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) handlers.current.onChange?.(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    v.focus();
    v.dispatch({ selection: { anchor: v.state.doc.length } });
    return () => v.destroy();
  }, []);

  return (
    <div class="block-editor">
      <div ref={host} class="cm-host" />
      <div class="block-editor-bar">
        <span class="hint">Ctrl/⌘+Enter で保存、Esc で取り消し</span>
        <span class="fill" />
        <button class="btn" disabled={busy} onClick={() => onCancel()}>
          取り消し
        </button>
        <button class="btn pri" disabled={busy} onClick={() => onSave(view.current!.state.doc.toString())}>
          {busy ? "保存中…" : "保存"}
        </button>
      </div>
    </div>
  );
}
