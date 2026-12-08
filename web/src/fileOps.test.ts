import { describe, expect, it } from "vitest";
import { baseRange, moved, nameError, withExt } from "./fileOps";

describe("エクスプローラーの名前", () => {
  it("誤りを見つける", () => {
    expect(nameError("", [])).toBe("名前を入れてください");
    expect(nameError("a:b", [])).toContain("使えません");
    expect(nameError(".x", [])).toContain("「.」");
    expect(nameError("メモ.md", ["メモ.md"])).toContain("すでにあります");
    expect(nameError("メモ.md", ["メモ.md"], "メモ.md")).toBeNull();
    expect(nameError("sub/メモ.md", ["sub"])).toBeNull();
  });
  it("拡張子を補い、拡張子の前までを選ぶ", () => {
    expect(withExt("メモ")).toBe("メモ.md");
    expect(withExt("data.csv")).toBe("data.csv");
    expect(baseRange("メモ.md")).toEqual([0, 2]);
    expect(baseRange("フォルダー")).toEqual([0, 5]);
  });
  it("名前を変えたあとのパス", () => {
    expect(moved("a/b/c.md", "a/b", "a/x")).toBe("a/x/c.md");
    expect(moved("a/bc.md", "a/b", "a/x")).toBe("a/bc.md");
  });
});
