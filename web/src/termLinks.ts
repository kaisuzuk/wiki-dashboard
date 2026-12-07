/**
 * ターミナルに出たファイルのパスと URL を見つけて、Wiki のノートとして開く先を決める。
 * 読めるのは相対パス（ターミナルの作業フォルダーから）、絶対パス、`path:行番号`、`path#見出し`。
 * Wiki の外のパスと、Wiki にないファイルは開かない。
 */

export type TermLink = { start: number; end: number; text: string; url?: string; path?: string; line?: number; heading?: string };

const STOP = `\\s"'\`()<>\\[\\]{}「」『』（）、。，`;
const URL_RE = /https?:\/\/[^\s"'`<>()\[\]「」、。]+/g;
const PATH_RE = new RegExp(`[^${STOP}]*[^${STOP}:.#]\\.[A-Za-z0-9]{1,8}(?::\\d+(?::\\d+)?|#[^${STOP}]+)?`, "g");

/** 1行の中のリンクの候補（start・end は文字の位置。end は含まない） */
export function findLinks(text: string): TermLink[] {
  const out: TermLink[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,:;!?]+$/, "");
    out.push({ start: m.index!, end: m.index! + url.length, text: url, url });
  }
  const inUrl = (i: number) => out.some((l) => l.url && i >= l.start && i < l.end);
  for (const m of text.matchAll(PATH_RE)) {
    if (inUrl(m.index!)) continue;
    const raw = m[0];
    const pm = /^(.*?)(?::(\d+)(?::\d+)?|#(.+))?$/.exec(raw)!;
    out.push({ start: m.index!, end: m.index! + raw.length, text: raw, path: pm[1], line: pm[2] ? Number(pm[2]) : undefined, heading: pm[3] });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** ターミナルのパスを Wiki からのパスにする。Wiki の外なら null */
export function wikiPath(path: string, cwd: string, wiki: string): string | null {
  const nfc = (s: string) => s.normalize("NFC").replace(/\/+$/, "");
  const root = nfc(wiki);
  let abs = nfc(path);
  if (abs.startsWith("~")) return null;
  if (!abs.startsWith("/")) abs = `${nfc(cwd || wiki)}/${abs}`;
  const parts: string[] = [];
  for (const p of abs.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  const full = "/" + parts.join("/");
  if (!full.startsWith(root + "/")) return null;
  return full.slice(root.length + 1);
}

/** 画面の1行の文字と、各文字が始まる列（0 始まり）と幅。全角は2列 */
export function cellText(cells: { chars: string; width: number }[]): { text: string; col: number[]; width: number[] } {
  let text = "";
  const col: number[] = [];
  const width: number[] = [];
  cells.forEach((c, x) => {
    if (c.width === 0) return; // 全角の2列目
    const ch = c.chars || " ";
    for (let k = 0; k < ch.length; k++) (col.push(x), width.push(c.width));
    text += ch;
  });
  return { text, col, width };
}
