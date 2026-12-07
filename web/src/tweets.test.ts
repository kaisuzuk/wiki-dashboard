import { describe, expect, it } from "vitest";
import { appendTweet, tweetText } from "./tweets";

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
  it("1行にそろえ、整理の印と読まれないようにする", () => {
    expect(tweetText("  A\n → B  ")).toBe("A→B");
    expect(appendTweet(DAILY, "   ", "10:00")).toBe(DAILY);
  });
});
