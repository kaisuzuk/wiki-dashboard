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
export async function highlightLines(path: string, text: string): Promise<Tok[][] | null> {
  const desc = languageFor(path);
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
