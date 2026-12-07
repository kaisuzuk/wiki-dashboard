import { describe, expect, it } from "vitest";
import { readItems } from "./home";
import { choices, inventory, monthEnd, setFields } from "./inventory";

const TODAY = "2026-12-07";
const file = (path: string, text: string) => ({ path, text, mtime: Date.UTC(2026, 11, 6) / 1000 });

describe("要確認の棚卸", () => {
  it("直し方ごとに分ける", () => {
    const items = readItems(
      [
        file("3_tasks/a.md", "# A\n\n- 状態: doing\n- 期限: 未確認\n"),
        file("3_tasks/b.md", "# B\n\n- 状態: doing\n- 期限: 2026-12-01（仮）\n"),
        file("3_tasks/c.md", "# C\n\n- 状態: done\n- 期限: 未確認\n"),
        file("3_tasks/d.md", "# D\n\n- 期限: なし（定常）\n"),
        file("3_tasks/e.md", "# E\n\n- 状態: waiting\n- 確認日: 2026-12-05\n"),
        file("3_tasks/f.md", "# F\n\n- 状態: planned\n- 予定日: 2026-12-01\n"),
      ],
      TODAY,
    );
    const g = Object.fromEntries(inventory(items, TODAY).map((x) => [x.kind, x.fixes.map((f) => f.item.title)]));
    expect(g).toEqual({ due: ["A", "B"], status: ["D"], followUp: ["E"], planned: ["F"] });
  });
  it("月末（今日が月末なら来月末）", () => {
    expect(monthEnd("2026-12-07")).toBe("2026-12-31");
    expect(monthEnd("2026-12-31")).toBe("2027-01-31");
    expect(choices("due", TODAY)[2].change).toEqual({ 期限: "2026-12-31（仮）" });
  });
  it("管理情報を書き換える・足す", () => {
    expect(setFields("# A\n\n- 状態: doing\n- 期日: 未確認\n\n## 背景\n- 期限: x\n", { 期限: "2026-12-14（仮）" })).toBe(
      "# A\n\n- 状態: doing\n- 期日: 2026-12-14（仮）\n\n## 背景\n- 期限: x\n",
    );
    expect(setFields("# A\n\n- 状態: waiting\n\n本文\n", { 確認日: "2026-12-14" })).toBe("# A\n\n- 状態: waiting\n- 確認日: 2026-12-14\n\n本文\n");
    expect(setFields("# A\n本文\n", { 状態: "doing" })).toBe("# A\n\n- 状態: doing\n\n本文\n");
  });
});

describe("書き方を直す", () => {
  it("上のまとまりで直せない規則をファイルごとに1行", () => {
    const lint = [
      { path: "3_tasks/a.md", line: 3, rule: "状態", level: "error" as const, message: "状態" },
      { path: "3_tasks/a.md", line: 1, rule: "次のアクション", level: "warn" as const, message: "次のアクション" },
      { path: "1_daily/2026-W50/2026-12-07.md", line: 8, rule: "作業ログの見出し", level: "error" as const, message: "見出し" },
      { path: "1_daily/2026-W50/2026-12-07.md", line: 12, rule: "進捗の行数", level: "warn" as const, message: "行数" },
    ];
    const g = inventory([], TODAY, lint).find((x) => x.kind === "lint")!;
    expect(g.fixes.map((f) => [f.item.path, f.line, f.note])).toEqual([
      ["1_daily/2026-W50/2026-12-07.md", 8, "見出し（ほか1件）"],
      ["3_tasks/a.md", 1, "次のアクション"],
    ]);
  });
});
