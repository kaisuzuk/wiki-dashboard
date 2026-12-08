import { describe, expect, it } from "vitest";
import fixtureJson from "../demo/fixture.json";
import { classify, GROUPS, nextUp, parseDate, readItems, readMeta, relDue, todayTasks, triage, type HomeFile } from "./home";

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
    expect(parseDate("なし")).toBeNull();
    expect(parseDate("なし（定例）")).toBeNull();
    expect(parseDate("2026-12-20（仮）")).toBe("2026-12-20");
  });

  it("次回確認日を確認日として、active を doing として読む", () => {
    const [i] = readItems([{ path: "2_projects/X/README.md", text: "# X\n\n- 状態: active\n- 次回確認日: 2026-12-08\n", mtime: OLD }], TODAY);
    expect(i).toMatchObject({ status: "doing", followUp: "2026-12-08" });
  });
});

describe("期限の書き方（仮・なし・未確認）", () => {
  const NOW = new Date(2026, 11, 5).getTime() / 1000;
  const item = (due: string, status = "planned") => ({ path: `3_tasks/${due}.md`, text: `# ${due}\n\n- 状態: ${status}\n- 期限: ${due}\n`, mtime: NOW });
  const check = (files: HomeFile[]) => classify(readItems(files, TODAY), TODAY).find((x) => x.key === "check")!.entries.map((e) => [e.item.title, e.note]);
  it("なし・なし（理由）は期限なし、未確認は要確認、完了・中止は対象外", () => {
    expect(check([item("なし"), item("なし（定例）"), item("未確認"), item("未確認", "done")])).toEqual([["未確認", "期限が未確認"]]);
  });
  it("仮の期限は「仮」を付け、過ぎたら「仮の期限を過ぎた」と出す", () => {
    const r = triage(readItems([item("2026-12-01（仮）"), item("2026-12-09（仮）", "doing")], TODAY), TODAY);
    expect(r.attention.map((l) => l.note)).toEqual(["仮の期限を4日過ぎた"]);
    expect(r.today.map((l) => l.note)).toEqual(["進行中　期限 12/09（仮）"]);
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

describe("ホームの整理（今日やる・先に片づける・待ち）", () => {
  const t = () => triage(readItems(fixture(), TODAY), TODAY);
  it("1件は1か所にだけ出る", () => {
    const r = t();
    const paths = [...r.today, ...r.attention, ...r.waiting].map((l) => l.item.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
  it("期限切れ・要確認は先に片づけるへ、止まっている進行中は今日やるで理由を出す", () => {
    const r = t();
    expect(r.attention.map((l) => l.item.title)).toContain("報告資料の作成");
    expect(r.attention.map((l) => l.item.title)).toContain("ログ整理");
    const perf = r.today.find((l) => l.item.title === "性能測定")!;
    expect(perf.warn).toBe(true);
    expect(r.waiting.map((l) => l.item.title)).not.toContain("問い合わせ回答");
  });
});

describe("次の一手と期限の出し方", () => {
  const NOW = new Date(2026, 11, 5).getTime() / 1000;
  const task = (name: string, f: string) => ({ path: `3_tasks/${name}.md`, text: `# ${name}\n\n${f}\n`, mtime: NOW });
  it("期限は今日からの日数で短く出す", () => {
    const due = (d: string) => relDue(readItems([task("x", `- 状態: doing\n- 期限: ${d}`)], TODAY)[0], TODAY);
    expect(due("2026-12-01")).toEqual({ text: "4日超過", level: "late" });
    expect(due("2026-12-05")).toEqual({ text: "今日まで", level: "late" });
    expect(due("2026-12-06")).toEqual({ text: "明日まで", level: "soon" });
    expect(due("2026-12-08")).toEqual({ text: "あと3日", level: "soon" });
    expect(due("2026-12-11").text).toBe("あと6日");
    expect(due("2026-12-30").text).toBe("12/30");
  });
  it("期限切れ→今日・明日→期限のある進行中→予定日が今日→期限のない進行中の順。記録中は除く", () => {
    const items = readItems(
      [
        task("期限なし", "- 状態: doing"),
        task("予定", "- 状態: planned\n- 予定日: 2026-12-05"),
        task("来週", "- 状態: doing\n- 期限: 2026-12-12"),
        task("明日", "- 状態: planned\n- 予定日: 2026-12-05\n- 期限: 2026-12-06"),
        task("過ぎた", "- 状態: doing\n- 期限: 2026-12-02"),
        task("記録中", "- 状態: doing\n- 期限: 2026-12-01"),
      ],
      TODAY,
    );
    const r = triage(items, TODAY);
    expect(nextUp(r.today, TODAY, (i) => i.title === "記録中").map((l) => l.item.title)).toEqual(["過ぎた", "明日", "来週", "予定", "期限なし"]);
  });
  it("先に片づけるは理由のまとまりの順に並ぶ", () => {
    const r = triage(readItems(fixture(), TODAY), TODAY);
    const order = r.attention.map((l) => GROUPS.indexOf(l.group as (typeof GROUPS)[number]));
    expect(order.every((g) => g >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
