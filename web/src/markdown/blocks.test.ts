import { describe, expect, it } from "vitest";
import { rebaseBlock, replaceLines, resolveLink, splitBlocks } from "./blocks";

const DAILY = `# 2026-12-04

## 作業ログ

### 09:00〜09:30 定例会議

- 種別: 会議
- 進捗: 週の予定を共有

### 09:40〜11:30 検索APIの改修

- 関連: [検索APIの改修](../../3_tasks/検索APIの改修.md)
- 進捗: 解析を追加
`;

describe("splitBlocks", () => {
  it("最上位のブロックごとに行範囲を持つ", () => {
    const b = splitBlocks(DAILY);
    expect(b.map((x) => [x.start, x.end])).toEqual([[0, 1], [2, 3], [4, 5], [6, 8], [9, 10], [11, 13]]);
    expect(b[3].source).toBe("- 種別: 会議\n- 進捗: 週の予定を共有");
    expect(b[3].html).toContain("<li>種別: 会議</li>");
  });

  it("生の HTML は文字として表示する", () => {
    const b = splitBlocks("<script>alert(1)</script>\n");
    expect(b[0].html).not.toContain("<script>");
  });

  it("コードブロックは1つのブロック", () => {
    const b = splitBlocks("前\n\n```\na\n\nb\n```\n\n後\n");
    expect(b.map((x) => x.source)).toEqual(["前", "```\na\n\nb\n```", "後"]);
  });
});

describe("replaceLines", () => {
  it("ブロックの行だけを差し替える", () => {
    const b = splitBlocks(DAILY)[3];
    const out = replaceLines(DAILY, b.start, b.end, "- 種別: 会議\n- 進捗: 済\n- 残課題: なし");
    expect(out).toContain("- 進捗: 済\n- 残課題: なし\n\n### 09:40");
    expect(out.startsWith("# 2026-12-04\n")).toBe(true);
  });
});

describe("rebaseBlock", () => {
  it("編集中に別の場所が変わっても、自分のブロックを差し替えられる", () => {
    const original = "- 種別: 会議\n- 進捗: 週の予定を共有";
    const latest = DAILY + "\n### 13:00〜14:00 AI が追記\n\n- 進捗: 追記\n";
    const out = rebaseBlock(latest, original, "- 種別: 会議\n- 進捗: 済");
    expect(out).toContain("- 進捗: 済");
    expect(out).toContain("AI が追記");
  });

  it("自分のブロック自体が変わっていたら null", () => {
    const latest = DAILY.replace("週の予定を共有", "AI が書き換えた");
    expect(rebaseBlock(latest, "- 種別: 会議\n- 進捗: 週の予定を共有", "x")).toBeNull();
  });
});

describe("画像", () => {
  it("imageSrc で画像の URL を差し替える", () => {
    const [b] = splitBlocks("![図](../_images/a.png)\n", (src) => `/api/raw?path=${encodeURIComponent(src)}`);
    expect(b.html).toContain('src="/api/raw?path=..%2F_images%2Fa.png"');
    expect(b.html).toContain('alt="図"');
  });
});

describe("resolveLink", () => {
  it("ノートの場所を基準に相対リンクを解く", () => {
    expect(resolveLink("1_daily/2026-W49/2026-12-04.md", "../../3_tasks/検索APIの改修.md")).toBe("3_tasks/検索APIの改修.md");
    expect(resolveLink("1_daily/a.md", "%E8%A8%AD%E8%A8%88.md")).toBe("1_daily/設計.md");
  });
  it("外部リンクと Wiki の外は null", () => {
    expect(resolveLink("a.md", "https://example.com")).toBeNull();
    expect(resolveLink("a.md", "../outside.md")).toBeNull();
    expect(resolveLink("a.md", "#見出し")).toBeNull();
  });
});
