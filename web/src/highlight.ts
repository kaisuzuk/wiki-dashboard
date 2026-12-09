/**
 * シンタックスハイライト：ファイル名から言語を決め（@codemirror/language-data。言語の文法は使うときに読み込む）、
 * 行ごとに `tok-*` のクラスの付いた断片にする。色は app.css の `.tok-*`。
 */
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";

export type Tok = { text: string; cls: string };

/** 色を付けない大きさ（これより大きいファイルは本文のまま出す） */
export const HIGHLIGHT_MAX = 300_000;

export function languageFor(path: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(languages, path.split("/").pop() ?? "");
}

/** 言語が分からないか大きすぎるときは null */
export function highlightLines(path: string, text: string): Promise<Tok[][] | null> {
  return highlightWith(languageFor(path), text);
}

/** コードブロックの言語名（```ts など）から */
export function highlightLang(name: string, text: string): Promise<Tok[][] | null> {
  return highlightWith(LanguageDescription.matchLanguageName(languages, name, true), text);
}

/** pre > code.language-xxx に色を付ける（比較タブの整形表示のコードブロック）。付けたものには data-hl を付ける。 */
export function highlightBlocks(root: HTMLElement) {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code[class*='language-']:not([data-hl])")) {
    code.dataset.hl = "1";
    const name = [...code.classList].find((c) => c.startsWith("language-"))?.slice(9) ?? "";
    const text = code.textContent ?? "";
    highlightLang(name, text.replace(/\n$/, "")).then((lines) => {
      if (!lines || code.textContent !== text) return;
      const frag = document.createDocumentFragment();
      lines.forEach((line, i) => {
        if (i) frag.append("\n");
        for (const t of line) {
          if (!t.cls) frag.append(t.text);
          else {
            const span = document.createElement("span");
            span.className = t.cls;
            span.textContent = t.text;
            frag.append(span);
          }
        }
      });
      code.replaceChildren(frag);
    }, () => undefined);
  }
}

async function highlightWith(desc: LanguageDescription | null, text: string): Promise<Tok[][] | null> {
  if (!desc || text.length > HIGHLIGHT_MAX) return null;
  const support = await desc.load();
  const tree = support.language.parser.parse(text);
  const lines: Tok[][] = [[]];
  highlightCode(
    text,
    tree,
    classHighlighter,
    (t, cls) => lines[lines.length - 1].push({ text: t, cls }),
    () => lines.push([]),
  );
  return lines;
}
