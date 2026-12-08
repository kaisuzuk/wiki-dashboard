import { describe, expect, it } from "vitest";
import { groups, match, type Candidate } from "./related";

const c = (title: string, lastLogged: string | null = null, kind: "task" | "project" = "task"): Candidate => ({ path: `3_tasks/${title}.md`, title, kind, note: "", lastLogged });

describe("match", () => {
  it("空白で区切った語がすべて含まれるとき、その位置", () => {
    expect(match("検索APIの改修", "api 改修")).toEqual([2, 3, 4, 6, 7]);
    expect(match("検索APIの改修", "性能")).toBeNull();
  });
});

describe("groups", () => {
  const all = [c("検索APIの改修", "2026-12-07"), c("性能測定", "2026-11-01"), c("全文検索の導入", null, "project"), c("ログ整理", "2026-12-05")];
  it("空のときは今日やると最近記録したもの（14日以内、新しい順）", () => {
    const g = groups({ all, today: [all[0]] }, "", "2026-12-08");
    expect(g.map((x) => x.label)).toEqual(["今日やる", "最近記録した"]);
    expect(g[1].items.map((x) => x.title)).toEqual(["ログ整理"]);
    expect(g[1].items[0].note).toBe("12/05");
  });
  it("打った語に合うものを、先頭から一致するものを先に", () => {
    const g = groups({ all, today: [] }, "検索", "2026-12-08");
    expect(g[0].items.map((x) => x.title)).toEqual(["検索APIの改修", "全文検索の導入"]);
    expect(g[0].items[0].marks).toEqual([0, 1]);
  });
  it("合うものがなければ空", () => {
    expect(groups({ all, today: [] }, "存在しない", "2026-12-08")).toEqual([]);
  });
});
