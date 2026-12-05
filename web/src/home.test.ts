import { describe, expect, it } from "vitest";
import fixtureJson from "../demo/fixture.json";
import { classify, parseDate, readItems, readMeta, todayTasks, type HomeFile } from "./home";

// サンプル Wiki（web/demo/fixture.json は npm run build:demo で tests/fixtures/wiki から作る）
const OLD = new Date(2026, 10, 1).getTime() / 1000; // ファイルの更新日は 11/01 にそろえる
const fixture = (): HomeFile[] =>
  Object.entries(fixtureJson as Record<string, string>)
    .filter(([p]) => /^(3_tasks\/|2_projects\/[^/]+\/README\.md$|1_daily\/\d{4}-W)/.test(p))
    .map(([path, text]) => ({ path, text, mtime: OLD }));

const TODAY = "2026-12-05";
const titles = (key: string) => {
  const s = classify(readItems(fixture(), TODAY), TODAY).find((x) => x.key === key)!;
  return s.entries.map((e) => e.item.title);
};

describe("管理情報", () => {
  it("冒頭の箇条書きだけを読み、別名をそろえる", () => {
    const m = readMeta("# 題\n\n- 状態: doing\n- 締切：2026/12/9\n\n## メモ\n\n- 状態: done\n");
    expect(m).toEqual({ title: "題", fields: { 状態: "doing", 期限: "2026/12/9" } });
    expect(parseDate("2026/12/9")).toBe("2026-12-09");
    expect(parseDate("来週")).toBeUndefined();
    expect(parseDate("")).toBeNull();
  });
});

describe("6区分（サンプル Wiki、今日 = 2026-12-05）", () => {
  it("今やること：doing と、予定日が今日の planned", () => {
    expect(titles("now")).toEqual(["検索APIの改修", "議事録テンプレートの整備", "性能測定"]);
  });
  it("期限：7日以内か過ぎたもの。完了は除く", () => {
    expect(titles("due")).toEqual(["報告資料の作成", "検索APIの改修", "議事録テンプレートの整備"]);
  });
  it("他者待ち：waiting のタスクと案件", () => {
    expect(titles("waiting").sort()).toEqual(["サンプル案件B", "問い合わせ回答", "帳票の改善"].sort());
  });
  it("停滞：doing で作業ログに7日以上出てこない", () => {
    expect(titles("stalled")).toEqual(["性能測定"]);
  });
  it("動いている案件：doing の案件と残りタスクの数", () => {
    const s = classify(readItems(fixture(), TODAY), TODAY).find((x) => x.key === "projects")!;
    expect(s.entries.map((e) => [e.item.title, e.note])).toEqual([["サンプル案件A", "残りタスク 2件 · 次の期限 12/10"]]);
  });
  it("要確認：確認日が来た待ち、予定日を過ぎた planned、読めない状態、動きのない待ち", () => {
    expect(titles("check").sort()).toEqual(["サンプル案件B", "ログ整理", "問い合わせ回答", "手順書の見直し"].sort());
  });
  it("今日のタスク：今やることと、今日が期限・今日の作業ログに出たもの", () => {
    expect(todayTasks(readItems(fixture(), TODAY), TODAY).map((i) => i.title)).toEqual(["検索APIの改修", "性能測定", "議事録テンプレートの整備"]);
  });
});
