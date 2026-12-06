import { describe, expect, it } from "vitest";
import { collapse, diffText, wordMarks, diffLines } from "./diff";

const BEFORE = `# 性能測定

- 状態: doing
- 期限: 2026-12-18

## メモ

計測は来週に行う。

| 項目 | 値 |
| --- | --- |
| 応答 | 120ms |
| 件数 | 30 |
`;

describe("diffText", () => {
  it("箇条書きと表は1行ずつ比べ、変わった行だけを削除と追加にする", () => {
    const after = BEFORE.replace("- 状態: doing", "- 状態: done").replace("| 件数 | 30 |", "| 件数 | 45 |");
    const ops = diffText(BEFORE, after);
    const changed = ops.filter((o) => o.op !== "same").map((o) => `${o.op}:${o.unit.source}`);
    expect(changed).toEqual(["del:- 状態: doing", "add:- 状態: done", "del:| 件数 | 30 |", "add:| 件数 | 45 |"]);
    // 表の行は見出しなしで表として出す
    const row = ops.find((o) => o.op === "add" && o.unit.source.startsWith("| 件数"))!;
    expect(row.unit.html).toContain("<td>");
    expect(row.unit.html).not.toContain("<thead>");
  });

  it("対になる変更は、変わった語に印を付ける", () => {
    const ops = diffText(BEFORE, BEFORE.replace("計測は来週に行う。", "計測は今週に行う。"));
    const add = ops.find((o) => o.op === "add")!;
    expect(add.unit.html).toContain('<span class="dw-add">今</span>');
    const del = ops.find((o) => o.op === "del")!;
    expect(del.unit.html).toContain('<span class="dw-del">来</span>');
  });

  it("新しいファイルはすべて追加になる", () => {
    const ops = diffText(null, "# 新規\n\n本文\n");
    expect(ops.map((o) => o.op)).toEqual(["add", "add"]);
  });

  it("リンクの中に入った印はタグを壊さない", () => {
    const a = "参照：[手順](a.md)";
    const b = "参照：[手順書](b.md)";
    const ops = diffText(a, b);
    const add = ops.find((o) => o.op === "add")!;
    expect(add.unit.html).toMatch(/<a href="b\.md">手順<span class="dw-add">書<\/span><\/a>/);
  });
});

describe("wordMarks", () => {
  it("まったく違う文は対にしない", () => {
    expect(wordMarks("りんごを買う", "会議の準備をする")).toBeNull();
  });
});

describe("collapse", () => {
  it("変わらない部分は前後2つを残してまとめる", () => {
    const text = Array.from({ length: 12 }, (_, i) => `段落${i}`).join("\n\n");
    const ops = diffText(text, text.replace("段落6", "段落六"));
    const shown = collapse(ops);
    expect(shown[0].kind).toBe("gap");
    expect(shown.filter((s) => s.kind === "op").length).toBe(6);
  });
});

describe("diffLines（コード）", () => {
  it("1行ずつ比べる", () => {
    const ops = diffLines("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(ops.map((o) => `${o.op}:${o.unit.source}`)).toEqual(["same:a", "del:b", "add:B", "same:c", "add:d"]);
  });
  it("新しいファイル", () => {
    expect(diffLines(null, "x\n").map((o) => o.op)).toEqual(["add"]);
  });
});
