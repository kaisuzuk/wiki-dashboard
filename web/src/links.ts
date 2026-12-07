import { linkFragment, resolveLink } from "./markdown/blocks";
import { revealHeading } from "./search";

/**
 * ノートの中のリンクを開く。`#見出し` は同じノートのその見出しへ、`ノート.md#見出し` はそのノートを開いて見出しへ移る。
 * Wiki の中のパスでなければ false（呼び出し側で別タブに開くなど）。
 */
export function followLink(from: string, href: string, onOpen: (path: string) => void): boolean {
  const fragment = linkFragment(href);
  const target = href.startsWith("#") ? from : resolveLink(from, href);
  if (target === null) return false;
  if (fragment) revealHeading(target, fragment);
  if (target !== from || !fragment) onOpen(target);
  return true;
}
