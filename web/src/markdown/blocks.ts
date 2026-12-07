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
/** 見出しの名前（リンクの `#…` で使う）。GitHub と同じく、小文字にして記号を除き、空白を - にする。日本語はそのまま */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * `#…` に当たる見出しの行（1 始まり）。見出しの名前（headingSlug）か見出しの文字そのものと比べる。
 * 同じ名前の見出しが複数あれば、2つ目から `-1`・`-2` を付けた名前になる。コードブロックの中は見ない。
 */
export function headingLine(text: string, fragment: string): { line: number; text: string } | null {
  let want: string;
  try {
    want = decodeURIComponent(fragment.replace(/^#/, ""));
  } catch {
    want = fragment.replace(/^#/, "");
  }
  want = want.trim().normalize("NFC");
  if (!want) return null;
  const seen = new Map<string, number>();
  let fence = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence) continue;
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (!m) continue;
    const title = m[1].replace(/[*_`]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").normalize("NFC");
    const base = headingSlug(title);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const slug = n ? `${base}-${n}` : base;
    if (slug === want.toLowerCase() || title.trim() === want || base === headingSlug(want)) return { line: i + 1, text: lines[i] };
  }
  return null;
}

/** リンクの `#` 以降（なければ null） */
export function linkFragment(href: string): string | null {
  const i = href.indexOf("#");
  return i < 0 || i === href.length - 1 ? null : href.slice(i + 1);
}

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
