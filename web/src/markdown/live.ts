import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { IterMode, type SyntaxNode } from "@lezer/common";
import { api } from "../api";
import { followLink } from "../links";
import { createMarkdown, resolveLink } from "./blocks";

/**
 * Obsidian のライブプレビューと同じ形で Markdown を編集する。
 * ノート全体が1つのエディタで、文字の大きさ・太さ・行の高さはいつも整形表示と同じ。
 * カーソルのある行（インラインの書式は、カーソルがその範囲にあるとき）だけ記号を薄い色で出し、ほかは記号を隠す。
 */

const focusChanged = StateEffect.define<boolean>();
const renderer = createMarkdown();

class ImageWidget extends WidgetType {
  constructor(private src: string, private alt: string) {
    super();
  }
  eq(other: ImageWidget) {
    return this.src === other.src && this.alt === other.alt;
  }
  toDOM() {
    const img = document.createElement("img");
    img.className = "cm-live-img";
    img.src = this.src;
    img.alt = this.alt;
    return img;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-live-bullet";
    span.textContent = "•";
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(private checked: boolean, private from: number) {
    super();
  }
  eq(other: CheckboxWidget) {
    return this.checked === other.checked && this.from === other.from;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-live-task";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
      view.dispatch({ changes: { from: this.from, to: this.from + 3, insert: this.checked ? "[ ]" : "[x]" } });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement("hr");
    hr.className = "cm-live-hr";
    return hr;
  }
}

class TableWidget extends WidgetType {
  constructor(private html: string, private from: number) {
    super();
  }
  eq(other: TableWidget) {
    return this.html === other.html && this.from === other.from;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("div");
    dom.className = "md cm-live-table";
    dom.innerHTML = this.html;
    dom.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

const hide = Decoration.replace({});
const faint = Decoration.mark({ class: "cm-live-mark" });
const lineClass = (cls: string) => Decoration.line({ class: cls });

export function liveMarkdown(path: string, onOpen: (path: string) => void) {
  const imageSrc = (src: string) => {
    const relative = resolveLink(path, src);
    return relative === null ? src : api.rawUrl(relative);
  };

  const build = (state: EditorState, focused: boolean): DecorationSet => {
    const doc = state.doc;
    const tree = ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state);
    const out: Range<Decoration>[] = [];
    const ranges = state.selection.ranges;
    // カーソルが触れているか（行単位）
    const linesActive = (from: number, to: number) => {
      if (!focused) return false;
      const a = doc.lineAt(from).from;
      const b = doc.lineAt(to).to;
      return ranges.some((r) => r.from <= b && r.to >= a);
    };
    // カーソルが触れているか（その範囲）
    const spanActive = (from: number, to: number) => focused && ranges.some((r) => r.from <= to && r.to >= from);
    const eachLine = (from: number, to: number, cls: string) => {
      for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) out.push(lineClass(cls).range(doc.line(n).from));
    };
    // 記号を隠すか薄く出す。後ろの空白1つも一緒に隠す。
    const mark = (from: number, to: number, active: boolean, withSpace = false) => {
      if (from >= to) return;
      if (active) out.push(faint.range(from, to));
      else out.push(hide.range(from, withSpace && doc.sliceString(to, to + 1) === " " ? to + 1 : to));
    };
    const parentSpan = (node: SyntaxNode) => {
      const p = node.parent;
      return p ? spanActive(p.from, p.to) : false;
    };

    tree.iterate({
      mode: IterMode.IgnoreMounts, // コードブロックの中の言語の木（色付けに使う）には入らない
      enter: (ref) => {
        const node = ref.node;
        const name = ref.name;
        const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          eachLine(ref.from, ref.to, `cm-live-h${heading[2]}`);
          return;
        }
        switch (name) {
          case "HeaderMark":
            if (node.parent?.name.startsWith("ATX")) mark(ref.from, ref.to, linesActive(ref.from, ref.to), true);
            else mark(ref.from, ref.to, linesActive(ref.from, ref.to));
            return;
          case "StrongEmphasis":
            out.push(Decoration.mark({ class: "cm-live-strong" }).range(ref.from, ref.to));
            return;
          case "Emphasis":
            out.push(Decoration.mark({ class: "cm-live-em" }).range(ref.from, ref.to));
            return;
          case "Strikethrough":
            out.push(Decoration.mark({ class: "cm-live-strike" }).range(ref.from, ref.to));
            return;
          case "InlineCode":
            out.push(Decoration.mark({ class: "cm-live-icode" }).range(ref.from, ref.to));
            return;
          case "EmphasisMark":
          case "StrikethroughMark":
            mark(ref.from, ref.to, parentSpan(node));
            return;
          case "CodeMark":
            if (node.parent?.name === "InlineCode") mark(ref.from, ref.to, parentSpan(node));
            else out.push(Decoration.mark({ class: "cm-live-fence" }).range(ref.from, ref.to));
            return;
          case "CodeInfo":
            out.push(Decoration.mark({ class: "cm-live-fence" }).range(ref.from, ref.to));
            return;
          case "Link": {
            const active = spanActive(ref.from, ref.to);
            const url = node.getChild("URL");
            const href = url ? doc.sliceString(url.from, url.to) : "";
            out.push(Decoration.mark({ class: "cm-live-link", attributes: active ? {} : { "data-href": href } }).range(ref.from, ref.to));
            for (const child of ["LinkMark", "URL", "LinkTitle", "LinkLabel"]) {
              for (const c of node.getChildren(child)) mark(c.from, c.to, active);
            }
            return;
          }
          case "Image": {
            if (spanActive(ref.from, ref.to)) {
              for (const c of node.getChildren("LinkMark")) mark(c.from, c.to, true);
              const url = node.getChild("URL");
              if (url) mark(url.from, url.to, true);
              return false;
            }
            const url = node.getChild("URL");
            const marks = node.getChildren("LinkMark");
            const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : "";
            if (url) out.push(Decoration.replace({ widget: new ImageWidget(imageSrc(doc.sliceString(url.from, url.to)), alt) }).range(ref.from, ref.to));
            return false;
          }
          case "ListMark": {
            const active = linesActive(ref.from, ref.to);
            const text = doc.sliceString(ref.from, ref.to);
            const task = node.nextSibling?.name === "Task";
            if (active || !/^[-*+]$/.test(text)) {
              if (active) out.push(faint.range(ref.from, ref.to));
              return;
            }
            if (task) mark(ref.from, ref.to, false, true);
            else out.push(Decoration.replace({ widget: new BulletWidget() }).range(ref.from, ref.to));
            return;
          }
          case "TaskMarker": {
            if (linesActive(ref.from, ref.to)) {
              out.push(faint.range(ref.from, ref.to));
              return;
            }
            const checked = /x/i.test(doc.sliceString(ref.from, ref.to));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, ref.from) }).range(ref.from, ref.to));
            if (checked) {
              const line = doc.lineAt(ref.to);
              if (ref.to + 1 < line.to) out.push(Decoration.mark({ class: "cm-live-done" }).range(ref.to + 1, line.to));
            }
            return;
          }
          case "Blockquote":
            eachLine(ref.from, ref.to, "cm-live-quote");
            return;
          case "QuoteMark":
            mark(ref.from, ref.to, linesActive(ref.from, ref.to), true);
            return;
          case "HorizontalRule":
            if (linesActive(ref.from, ref.to)) out.push(faint.range(ref.from, ref.to));
            else out.push(Decoration.replace({ widget: new HrWidget() }).range(ref.from, ref.to));
            return false;
          case "FencedCode":
          case "CodeBlock":
            eachLine(ref.from, ref.to, "cm-live-codeblock");
            return;
          case "Table": {
            if (linesActive(ref.from, ref.to)) {
              eachLine(ref.from, ref.to, "cm-live-tablesrc");
              return false;
            }
            const from = doc.lineAt(ref.from).from;
            const to = doc.lineAt(ref.to).to;
            const html = renderer.render(doc.sliceString(from, to));
            out.push(Decoration.replace({ widget: new TableWidget(html, from), block: true }).range(from, to));
            return false;
          }
        }
        return;
      },
    });
    return Decoration.set(out, true);
  };

  const field = StateField.define<{ focused: boolean; decorations: DecorationSet }>({
    create(state) {
      return { focused: false, decorations: build(state, false) };
    },
    update(value, tr) {
      let focused = value.focused;
      for (const effect of tr.effects) if (effect.is(focusChanged)) focused = effect.value;
      const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (!tr.docChanged && !tr.selection && !treeChanged && focused === value.focused) return value;
      return { focused, decorations: build(tr.state, focused) };
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
  });

  // 記号を隠したリンクは、押すとそのノート（Wiki の外なら別タブ）を開く。
  const links = EditorView.domEventHandlers({
    mousedown(e) {
      const link = (e.target as Element | null)?.closest?.(".cm-live-link[data-href]");
      if (!link || e.button !== 0) return false;
      const href = link.getAttribute("data-href") ?? "";
      if (!href) return false;
      e.preventDefault();
      if (!followLink(path, href, onOpen)) window.open(href, "_blank", "noopener,noreferrer");
      return true;
    },
  });

  return [field, links, EditorView.focusChangeEffect.of((_, focused) => focusChanged.of(focused))];
}
