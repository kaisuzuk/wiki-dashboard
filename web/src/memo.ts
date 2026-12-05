/** 改善案の1行メモ（F-45）。Wiki の 5_notes/改善案.md に、日時つきの箇条書きで下に足していく。 */

export const MEMO_PATH = "5_notes/改善案.md";

export const MEMO_HEAD = `# 改善案

ダッシュボードの改善案の思いつき。ステータスバーの「改善案」から1行で足す（新しいものが下）。
`;

const ITEM = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} /;

const pad = (n: number) => String(n).padStart(2, "0");
export const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** 1行にそろえる（改行と連続する空白は1つの空白に） */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** メモを1件足した本文。ファイルがなければ見出しから作る。 */
export function appendMemo(text: string | null, memo: string, now: Date): string {
  const body = text ?? MEMO_HEAD;
  const base = body.replace(/\s*$/, "");
  const lastIsItem = ITEM.test(base.split("\n").pop() ?? "");
  return `${base}\n${lastIsItem ? "" : "\n"}- ${stamp(now)} ${oneLine(memo)}\n`;
}

export const countMemos = (text: string | null) => (text ?? "").split("\n").filter((l) => ITEM.test(l)).length;
