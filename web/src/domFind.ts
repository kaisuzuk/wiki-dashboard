import { findAll, type FindQuery } from "./markdown/find";

/**
 * 読むだけの表示（リポジトリのファイル、Markdown 以外）の中の検索と、検索結果の行への移動。
 * 文字は書き換えず、ブラウザの CSS Custom Highlight で色を付ける（::highlight(wd-find) など）。
 */

type Registry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const registry = (): Registry | null => (globalThis.CSS as unknown as { highlights?: Registry })?.highlights ?? null;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

function paint(name: string, ranges: Range[]) {
  const reg = registry();
  if (!reg || !HighlightCtor) return;
  if (ranges.length) reg.set(name, new HighlightCtor(...ranges));
  else reg.delete(name);
}

/** 本文の文字（検索の欄そのものは除く） */
function textNodes(root: Element): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest(".find-bar, script, style")) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

export function domMatches(root: Element, q: FindQuery): Range[] | null {
  const ranges: Range[] = [];
  for (const node of textNodes(root)) {
    const ms = findAll(node.data, q);
    if (ms === null) return null;
    for (const m of ms) {
      const r = document.createRange();
      r.setStart(node, m.from);
      r.setEnd(node, m.to);
      ranges.push(r);
    }
  }
  return ranges;
}

export function paintMatches(ranges: Range[], current: number) {
  paint("wd-find", ranges.filter((_, i) => i !== current));
  paint("wd-find-current", current >= 0 && ranges[current] ? [ranges[current]] : []);
}

export function clearMatches() {
  paint("wd-find", []);
  paint("wd-find-current", []);
}

/** 範囲が見えるように、いちばん近いスクロールする枠を動かす */
export function scrollToRange(range: Range) {
  const rect = range.getBoundingClientRect();
  let el: HTMLElement | null = range.startContainer.parentElement;
  while (el && !(el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  if (!el) return;
  const box = el.getBoundingClientRect();
  if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) el.scrollTop += rect.top - box.top - box.height / 3;
}

/** 検索結果の行（1 始まり）へ移って、しばらく色を付ける */
export function revealInDom(root: Element, line: number, text: string) {
  let range: Range | null = null;
  const pre = root.querySelector("pre.repo-code, pre.note-raw");
  const node = pre?.firstChild;
  if (node instanceof Text) {
    // ソースの表示：行の位置がそのまま分かる
    const lines = node.data.split("\n");
    const n = Math.max(1, Math.min(line, lines.length));
    const start = lines.slice(0, n - 1).reduce((a, l) => a + l.length + 1, 0);
    range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + lines[n - 1].length);
  } else {
    // 整形表示：行の文字（記号を除いた部分）が入っているところ
    const needle = text.replace(/^\s*(?:[#>*+-]+|\d+\.)\s*/, "").replace(/[*_`[\]]/g, "").trim().slice(0, 40);
    if (needle) {
      for (const t of textNodes(root)) {
        const i = t.data.indexOf(needle.slice(0, Math.min(needle.length, 20)));
        if (i >= 0) {
          range = document.createRange();
          range.setStart(t, i);
          range.setEnd(t, Math.min(t.data.length, i + needle.length));
          break;
        }
      }
    }
  }
  if (!range) return;
  scrollToRange(range);
  paint("wd-flash", [range]);
  setTimeout(() => paint("wd-flash", []), 1600);
}
