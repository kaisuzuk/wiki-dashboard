import { describe, expect, it } from "vitest";
import { appendMemo, countMemos, MEMO_HEAD } from "./memo";

const at = new Date(2026, 11, 5, 9, 7);

describe("改善案のメモ", () => {
  it("ファイルがなければ見出しから作る", () => {
    const out = appendMemo(null, "ホームに  週の\n予定を出す", at);
    expect(out).toBe(`${MEMO_HEAD}\n- 2026-12-05 09:07 ホームに 週の 予定を出す\n`);
    expect(countMemos(out)).toBe(1);
  });
  it("続けて足すと箇条書きがつながる", () => {
    const one = appendMemo(null, "A", at);
    const two = appendMemo(one, "B", new Date(2026, 11, 6, 18, 30));
    expect(two.endsWith("- 2026-12-05 09:07 A\n- 2026-12-06 18:30 B\n")).toBe(true);
    expect(countMemos(two)).toBe(2);
  });
  it("手で書いた文の後ろには空行を入れる", () => {
    expect(appendMemo("# 改善案\n\nメモ\n\n\n", "C", at)).toBe("# 改善案\n\nメモ\n\n- 2026-12-05 09:07 C\n");
  });
});
