import MarkdownIt from "markdown-it";
type Md = InstanceType<typeof MarkdownIt>;

/** 画像の src を、表示に使う URL に変える（Wiki 内の画像は /api/raw から読む）。 */
export type ImageSrc = (src: string) => string;

export function createMarkdown(): Md {
  // 生の HTML は表示しない（Wiki 内の文字列をそのまま実行させない）
  const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
  const image = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const imageSrc = (env as { imageSrc?: ImageSrc }).imageSrc;
    const src = tokens[idx].attrGet("src");
    if (imageSrc && src !== null) tokens[idx].attrSet("src", imageSrc(String(src)));
    return image(tokens, idx, options, env, self);
  };
  return md;
}

function toLines(source: string): string[] {
  const s = source.endsWith("\n") ? source.slice(0, -1) : source;
  return s === "" ? [] : s.split("\n");
}

/** 行範囲 [start, end) を newSource に差し替えた全文を返す。 */
export function replaceLines(text: string, start: number, end: number, newSource: string): string {
  const lines = text.split("\n");
  lines.splice(start, end - start, ...toLines(newSource));
  return lines.join("\n");
}

/**
 * 編集中にファイルが変わったとき、元のブロックが最新の全文にちょうど1回だけ残っていれば、
 * そこを差し替えた全文を返す。見つからない・複数ある場合は null（人が判断する）。
 */
export function rebaseBlock(latest: string, original: string, newSource: string): string | null {
  const lines = latest.split("\n");
  const target = toLines(original);
  if (target.length === 0) return null;
  const hits: number[] = [];
  for (let i = 0; i + target.length <= lines.length; i++) {
    if (target.every((l, k) => lines[i + k] === l)) hits.push(i);
  }
  if (hits.length !== 1) return null;
  return replaceLines(latest, hits[0], hits[0] + target.length, newSource);
}

/** ノートのフォルダーを基準に、相対リンクを Wiki 内のパスにする。Wiki の外なら null。 */
export function resolveLink(fromPath: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("#")) return null;
  let clean: string;
  try {
    clean = decodeURIComponent(href.split("#")[0].split("?")[0]);
  } catch {
    return null;
  }
  if (!clean) return null;
  const parts = clean.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const seg of clean.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}
