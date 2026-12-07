import { describe, expect, it } from "vitest";
import { highlightLines, languageFor } from "./highlight";

describe("シンタックスハイライト", () => {
  it("拡張子から言語を決める", () => {
    expect(languageFor("src/a.ts")?.name).toBe("TypeScript");
    expect(languageFor("b.cs")?.name).toBe("C#");
    expect(languageFor("memo.txt")).toBeNull();
  });
  it("行ごとに色の付いた断片にする", async () => {
    const lines = (await highlightLines("a.js", "const a = 1; // x\nlet b"))!;
    expect(lines.length).toBe(2);
    expect(lines[0].map((t) => t.text).join("")).toBe("const a = 1; // x");
    expect(lines[0].find((t) => t.text === "const")?.cls).toContain("tok-keyword");
    expect(lines[0].find((t) => t.text === "// x")?.cls).toContain("tok-comment");
  });
});
