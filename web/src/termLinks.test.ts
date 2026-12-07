import { describe, expect, it } from "vitest";
import { cellText, findLinks, wikiPath } from "./termLinks";

describe("ターミナルのリンク", () => {
  it("パス・行番号・見出し・URL を見つける", () => {
    const l = findLinks("Edited 3_tasks/資料作成.md:12 と [案件](2_projects/A/README.md#背景) と https://example.com/x.");
    expect(l.map((x) => [x.path ?? x.url, x.line, x.heading])).toEqual([
      ["3_tasks/資料作成.md", 12, undefined],
      ["2_projects/A/README.md", undefined, "背景"],
      ["https://example.com/x", undefined, undefined],
    ]);
  });
  it("URL の中はパスにしない", () => {
    expect(findLinks("see https://a.example/b/c.md").length).toBe(1);
  });
  it("Wiki の外は開かない", () => {
    expect(wikiPath("3_tasks/a.md", "/w", "/w")).toBe("3_tasks/a.md");
    expect(wikiPath("/w/5_notes/b.md", "/w", "/w")).toBe("5_notes/b.md");
    expect(wikiPath("../a.md", "/w/3_tasks", "/w")).toBe("a.md");
    expect(wikiPath("../x/a.md", "/w", "/w")).toBeNull();
    expect(wikiPath("/etc/passwd.txt", "/w", "/w")).toBeNull();
    expect(wikiPath("/wiki2/a.md", "/w", "/wiki")).toBeNull();
  });
  it("全角は2列", () => {
    const r = cellText([{ chars: "資", width: 2 }, { chars: "", width: 0 }, { chars: "a", width: 1 }]);
    expect(r).toEqual({ text: "資a", col: [0, 2], width: [2, 1] });
  });
});
