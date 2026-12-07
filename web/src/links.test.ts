import { describe, expect, it } from "vitest";
import { headingLine, headingSlug, linkFragment } from "./markdown/blocks";

const NOTE = "# 題\n\n## 背景と目的\n\n```\n## コードの中\n```\n\n## Next Step!\n\n## 背景と目的\n";

describe("見出しへのリンク", () => {
  it("見出しの名前", () => {
    expect(headingSlug("Next Step!")).toBe("next-step");
    expect(headingSlug("背景と目的")).toBe("背景と目的");
  });
  it("名前・見出しの文字・エンコードされた文字で探す。同じ見出しは -1 で2つ目", () => {
    expect(headingLine(NOTE, "背景と目的")?.line).toBe(3);
    expect(headingLine(NOTE, encodeURIComponent("背景と目的"))?.line).toBe(3);
    expect(headingLine(NOTE, "背景と目的-1")?.line).toBe(11);
    expect(headingLine(NOTE, "next-step")?.line).toBe(9);
    expect(headingLine(NOTE, "Next Step!")?.line).toBe(9);
    expect(headingLine(NOTE, "コードの中")).toBeNull();
  });
  it("リンクの # 以降", () => {
    expect(linkFragment("a.md#見出し")).toBe("見出し");
    expect(linkFragment("#x")).toBe("x");
    expect(linkFragment("a.md")).toBeNull();
  });
});

import { blockTarget, relatedPaths } from "./worklog";

describe("実績から開くノート", () => {
  const daily = "1_daily/2026-W49/2026-12-07.md";
  const block = (related: string) => ({ start: "09:00", end: "10:00", endUnknown: false, title: "作業", meeting: false, related, progress: "", remaining: "", line: 12, endLine: 16 });
  it("関連のリンクをすべて読む", () => {
    expect(relatedPaths("[案件](../../2_projects/A/README.md)、[タスク](../../3_tasks/t.md)", daily)).toEqual(["2_projects/A/README.md", "3_tasks/t.md"]);
  });
  it("タスクノートがあればそれを開く", () => {
    expect(blockTarget(block("[案件](../../2_projects/A/README.md) [タスク](../../3_tasks/t.md)"), daily)).toEqual({ path: "3_tasks/t.md" });
  });
  it("なければ Daily のその見出しへ", () => {
    expect(blockTarget(block("[案件](../../2_projects/A/README.md)"), daily)).toEqual({ path: daily, line: 13 });
    expect(blockTarget(block(""), daily)).toEqual({ path: daily, line: 13 });
  });
});
