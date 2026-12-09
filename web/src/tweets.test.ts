import { describe, expect, it } from "vitest";
import { appendTweet, deleteTweet, editTweet, tweetText, type Tweet } from "./tweets";

const DAILY = "# 2026-12-07\n\n## 予定\n\n## 作業ログ\n\n## 下書き（M365 Copilot日報）\n";

describe("appendTweet", () => {
  it("節がなければ下書きの前に作る", () => {
    expect(appendTweet(DAILY, "思いつき", "10:15")).toBe(
      "# 2026-12-07\n\n## 予定\n\n## 作業ログ\n\n## つぶやき\n\n- 10:15 思いつき\n\n## 下書き（M365 Copilot日報）\n",
    );
  });
  it("節の最後に足す", () => {
    const one = appendTweet(DAILY, "一つめ", "10:15");
    expect(appendTweet(one, "二つめ", "11:20")).toContain("## つぶやき\n\n- 10:15 一つめ\n- 11:20 二つめ\n\n## 下書き");
  });
  it("下書きの節もなければ最後に足す", () => {
    expect(appendTweet("# x\n\n## つぶやき\n", "a", "09:00")).toBe("# x\n\n## つぶやき\n\n- 09:00 a\n");
    expect(appendTweet("# x\n", "a", "09:00")).toBe("# x\n\n## つぶやき\n\n- 09:00 a\n");
  });
  it("行ごとに空白をそろえ、整理の印と読まれないようにする", () => {
    expect(tweetText("  A  \n\n → B  ")).toBe("A\n→B");
    expect(appendTweet(DAILY, "   ", "10:00")).toBe(DAILY);
  });
});

describe("複数行・編集・削除", () => {
  const text = "# x\n\n## つぶやき\n\n- 10:00 一行目\n  二行目 → 残す\n- 10:05 次\n";
  const t = (line: number, time: string, to = false): Tweet => ({ date: "2026-12-07", path: "p", time, text: "", to: to ? { title: "残す", path: null } : null, line, end: line });
  it("2行目から2つ下げて足す", () => {
    expect(appendTweet("# x\n", "a\nb", "09:00")).toBe("# x\n\n## つぶやき\n\n- 09:00 a\n  b\n");
  });
  it("編集しても時刻と行き先は残す", () => {
    expect(editTweet(text, t(5, "10:00", true), "新しい")).toBe("# x\n\n## つぶやき\n\n- 10:00 新しい → 残す\n- 10:05 次\n");
    expect(editTweet(text, t(7, "10:05"), "x\ny")).toBe("# x\n\n## つぶやき\n\n- 10:00 一行目\n  二行目 → 残す\n- 10:05 x\n  y\n");
  });
  it("消すと続きの行も消える。時刻が合わなければ null", () => {
    expect(deleteTweet(text, t(5, "10:00"))).toBe("# x\n\n## つぶやき\n\n- 10:05 次\n");
    expect(deleteTweet(text, t(5, "11:00"))).toBeNull();
  });
});
