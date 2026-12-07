import { describe, expect, it } from "vitest";
import { addEntry, addPlan, relatedPath, baseTitle, dailyPath, isoWeek, newDaily, parseLog, parsePlan, relatedLink, removeEntry, removePlan, retime, running, startEntry, stopEntry } from "./worklog";

const DAILY = `# 2026-12-04

## 予定

- 09:00〜09:30 定例会議

## 作業ログ

### 09:00〜09:30 定例会議

- 種別: 会議
- 関連: なし
- 進捗: 週の予定を共有
- 残課題: なし

## 下書き（M365 Copilot日報）
`;

describe("Daily のパス", () => {
  it("ISO 週番号でフォルダーを決める", () => {
    expect(dailyPath(new Date(2026, 11, 3))).toBe("1_daily/2026-W49/2026-12-03.md");
    expect(dailyPath(new Date(2027, 0, 1))).toBe("1_daily/2026-W53/2027-01-01.md");
    expect(isoWeek(new Date(2026, 0, 1))).toEqual({ year: 2026, week: 1 });
  });
  it("テンプレートの日付を埋める", () => {
    expect(newDaily("# {{date}}\n\n## 作業ログ\n", "2026-12-05")).toBe("# 2026-12-05\n\n## 作業ログ\n");
  });
});

describe("関連のリンク", () => {
  const from = "1_daily/2026-W49/2026-12-04.md";
  it("タスクはファイル名、案件はフォルダー名で書く", () => {
    expect(relatedLink(from, "3_tasks/検索APIの改修.md")).toBe("[検索APIの改修](../../3_tasks/検索APIの改修.md)");
    expect(relatedLink(from, "2_projects/サンプル案件A/README.md")).toBe("[サンプル案件A](../../2_projects/サンプル案件A/README.md)");
    expect(relatedLink(from, "1_daily/2026-W49/2026-12-03.md")).toBe("[2026-12-03](2026-12-03.md)");
  });
});

describe("作業ログ", () => {
  it("時間ブロックを読む", () => {
    const [b] = parseLog(DAILY);
    expect(b).toMatchObject({ start: "09:00", end: "09:30", title: "定例会議", meeting: true, progress: "週の予定を共有" });
    expect(running(DAILY)).toBeNull();
  });

  it("開始すると、作業ログの最後に記録中のブロックを足す", () => {
    const t = startEntry(DAILY, "10:05", { title: "検索APIの改修", meeting: false, related: "[検索APIの改修](../../3_tasks/検索APIの改修.md)" });
    expect(t).toContain(
      "- 残課題: なし\n\n### 10:05〜 検索APIの改修\n\n- 関連: [検索APIの改修](../../3_tasks/検索APIの改修.md)\n- 進捗: 作業中\n- 残課題: 未記入\n\n## 下書き（M365 Copilot日報）",
    );
    expect(running(t)).toMatchObject({ start: "10:05", end: null, title: "検索APIの改修" });
  });

  it("終了すると終了時刻を入れ、書いた進捗・残課題だけ差し替える", () => {
    let t = startEntry(DAILY, "10:05", { title: "検索APIの改修", meeting: false, related: null });
    t = stopEntry(t, "11:40", { progress: "解析を追加", remaining: "" });
    expect(t).toContain("### 10:05〜11:40 検索APIの改修\n\n- 関連: なし\n- 進捗: 解析を追加\n- 残課題: 未記入\n");
    expect(running(t)).toBeNull();
    expect(stopEntry(t, "12:00")).toBe(t);
  });

  it("進捗を入れずに終えると「作業中」を「未記入」にする", () => {
    let t = startEntry(DAILY, "10:05", { title: "作業A", meeting: false, related: null });
    expect(parseLog(t).pop()!.progress).toBe("作業中");
    t = stopEntry(t, "10:30");
    expect(t).toContain("### 10:05〜10:30 作業A\n\n- 関連: なし\n- 進捗: 未記入\n");
  });

  it("「（終了時刻未記録）」は記録中と読まない。時刻を入れると外れる", () => {
    for (const h of ["### 10:00〜 作業A（終了時刻未記録）", "### 10:00〜（終了時刻未記録） 作業A"]) {
      const t = `# d\n\n## 作業ログ\n\n${h}\n\n- 関連: なし\n- 進捗: 未記入\n- 残課題: 未記入\n`;
      const [b] = parseLog(t);
      expect(b).toMatchObject({ start: "10:00", end: null, endUnknown: true, title: "作業A" });
      expect(running(t)).toBeNull();
      expect(retime(t, b, "10:05", null)).toContain("### 10:05〜 作業A（終了時刻未記録）\n");
      expect(retime(t, b, "10:00", "11:00")).toContain("### 10:00〜11:00 作業A\n");
    }
  });

  it("会議は種別を書く", () => {
    const t = startEntry(DAILY, "15:00", { title: "要件レビュー", meeting: true, related: null });
    expect(t).toContain("### 15:00〜 要件レビュー\n\n- 種別: 会議\n- 関連: なし\n");
  });

  it("記録中に別の作業を始めると、前の作業を同じ時刻で終える", () => {
    let t = startEntry(DAILY, "10:00", { title: "作業A", meeting: false, related: null });
    t = startEntry(t, "10:30", { title: "作業B", meeting: false, related: null });
    const bs = parseLog(t);
    expect(bs.map((b) => [b.start, b.end, b.title])).toEqual([
      ["09:00", "09:30", "定例会議"],
      ["10:00", "10:30", "作業A"],
      ["10:30", null, "作業B"],
    ]);
  });

  it("手で足した行が残っていても、項目を差し替える", () => {
    let t = startEntry(DAILY, "10:00", { title: "作業A", meeting: false, related: null });
    t = t.replace("- 残課題: 未記入\n", "- 残課題: 未記入\n- メモ: 手で書いた\n");
    t = stopEntry(t, "10:20", { remaining: "テスト" });
    expect(t).toContain("- 残課題: テスト\n- メモ: 手で書いた\n");
  });

  it("作業ログの節がなければ下書きの前に作る", () => {
    const t = startEntry("# 2026-12-05\n\n## 予定\n\n## 下書き（M365 Copilot日報）\n", "09:00", { title: "作業A", meeting: false, related: null });
    expect(t).toBe(
      "# 2026-12-05\n\n## 予定\n\n## 作業ログ\n\n### 09:00〜 作業A\n\n- 関連: なし\n- 進捗: 作業中\n- 残課題: 未記入\n\n## 下書き（M365 Copilot日報）\n",
    );
  });

  it("テンプレートから作った空の Daily に書ける", () => {
    const t = startEntry(newDaily("# {{date}}\n\n## 予定\n\n## 作業ログ\n\n## 下書き（M365 Copilot日報）\n", "2026-12-05"), "09:00", { title: "作業A", meeting: false, related: null });
    expect(t).toBe(
      "# 2026-12-05\n\n## 予定\n\n## 作業ログ\n\n### 09:00〜 作業A\n\n- 関連: なし\n- 進捗: 作業中\n- 残課題: 未記入\n\n## 下書き（M365 Copilot日報）\n",
    );
  });

  it("作業ログが最後の節でも書ける", () => {
    const t = startEntry("# d\n\n## 作業ログ\n", "09:00", { title: "作業A", meeting: false, related: null });
    expect(t).toBe("# d\n\n## 作業ログ\n\n### 09:00〜 作業A\n\n- 関連: なし\n- 進捗: 作業中\n- 残課題: 未記入\n");
  });
});

describe("予定", () => {
  it("時刻のある行を時刻順に読む", () => {
    const t = "# d\n\n## 予定\n\n- 15:00〜16:00 要件レビュー\n- 09:00〜09:30 定例会議 （Outlook）\n- 買い物メモ\n- 13:00 電話\n\n## 作業ログ\n\n- 10:00〜11:00 これは予定ではない\n";
    expect(parsePlan(t)).toEqual([
      { start: "09:00", end: "09:30", title: "定例会議", outlook: true },
      { start: "13:00", end: null, title: "電話", outlook: false },
      { start: "15:00", end: "16:00", title: "要件レビュー", outlook: false },
    ]);
  });
});

describe("時刻の調整", () => {
  it("見出しの時刻だけを書き換える", () => {
    const t = retime(DAILY, { start: "09:00", end: "09:30", title: "定例会議" }, "09:05", "09:45");
    expect(t).toContain("### 09:05〜09:45 定例会議\n\n- 種別: 会議");
    expect(parseLog(t)).toHaveLength(1);
  });
  it("記録中のブロックは開始だけ変える", () => {
    const t0 = startEntry(DAILY, "10:03", { title: "作業A", meeting: false, related: null });
    const t = retime(t0, { start: "10:03", end: null, title: "作業A" }, "10:00", null);
    expect(running(t)?.start).toBe("10:00");
  });
});

describe("時刻の書き方の揺れ", () => {
  it("予定は ～ や - や全角のコロン、チェックボックスも読む", () => {
    const t = "## 予定\n\n- 9:00～9:30 朝会\n- 13:00-14:00 打合せ\n- [ ] 15：00〜16：00 レビュー\n";
    expect(parsePlan(t).map((p) => [p.start, p.end, p.title])).toEqual([
      ["09:00", "09:30", "朝会"],
      ["13:00", "14:00", "打合せ"],
      ["15:00", "16:00", "レビュー"],
    ]);
  });
  it("作業ログの見出しも ～ を読む", () => {
    expect(parseLog("## 作業ログ\n\n### 10:00～11:00 作業A\n")[0]).toMatchObject({ start: "10:00", end: "11:00" });
  });
});

describe("中断", () => {
  it("中断すると見出しの作業名に（中断）を付ける", () => {
    let t = startEntry(DAILY, "10:45", { title: "検討", meeting: false, related: null });
    t = stopEntry(t, "12:29", { pause: true });
    expect(t).toContain("### 10:45〜12:29 検討（中断）\n");
    expect(baseTitle("検討（中断）")).toBe("検討");
  });
});

describe("あとから入れる", () => {
  it("実績は開始時刻の順の位置に入る", () => {
    let t = startEntry(DAILY, "13:00", { title: "午後", meeting: false, related: null });
    t = addEntry(t, { start: "09:30", end: "10:00", title: "朝の確認", meeting: false, related: null });
    t = addEntry(t, { start: "11:00", end: "11:30", title: "打合せ", meeting: true, related: null });
    expect(parseLog(t).map((b) => [b.start, b.end, b.title, b.meeting])).toEqual([
      ["09:00", "09:30", "定例会議", true],
      ["09:30", "10:00", "朝の確認", false],
      ["11:00", "11:30", "打合せ", true],
      ["13:00", null, "午後", false],
    ]);
    expect(t).toContain("### 09:30〜10:00 朝の確認\n\n- 関連: なし\n- 進捗: 未記入\n- 残課題: 未記入\n\n### 11:00〜11:30 打合せ\n\n- 種別: 会議\n");
  });
  it("作業ログの節がなければ作る", () => {
    const t = addEntry("# 2026-12-04\n\n## 予定\n", { start: "09:00", end: "09:30", title: "A", meeting: false, related: null });
    expect(parseLog(t)).toHaveLength(1);
  });
  it("予定は時刻の順に入り、節がなければ作る", () => {
    let t = addPlan(DAILY, "08:30", "09:00", "早朝");
    t = addPlan(t, "23:00", "23:30", "夜");
    const ps = parsePlan(t).map((p) => p.title);
    expect(ps[0]).toBe("早朝");
    expect(ps[ps.length - 1]).toBe("夜");
    const u = addPlan("# 2026-12-04\n\n## 作業ログ\n", "10:00", "11:00", "会議");
    expect(parsePlan(u).map((p) => p.title)).toEqual(["会議"]);
    const e = addPlan("# d\n\n## 予定\n\n## 作業ログ\n", "10:00", "11:00", "X");
    expect(e).toBe("# d\n\n## 予定\n\n- 10:00〜11:00 X\n\n## 作業ログ\n");
  });
});

describe("関連のリンク", () => {
  it("相対パスを Wiki のパスに戻す", () => {
    const from = "1_daily/2026-W49/2026-12-04.md";
    expect(relatedPath(relatedLink(from, "3_tasks/検索APIの改修.md"), from)).toBe("3_tasks/検索APIの改修.md");
    expect(relatedPath(relatedLink(from, "2_projects/サンプル 案件/README.md"), from)).toBe("2_projects/サンプル 案件/README.md");
    expect(relatedPath("なし", from)).toBeNull();
  });
});

describe("消す", () => {
  const text = "# d\n\n## 予定\n\n- 09:00〜09:30 朝会\n- 10:00〜11:00 定例 （Outlook）\n\n## 作業ログ\n\n### 09:00〜09:30 朝会\n\n- 種別: 会議\n- 関連: なし\n\n### 09:30〜10:00 メール\n\n- 関連: なし\n\n## 下書き\n";
  it("時間ブロックを消す", () => {
    const t = removeEntry(text, { start: "09:00", end: "09:30", title: "朝会" });
    expect(parseLog(t).map((b) => b.title)).toEqual(["メール"]);
    expect(t).toContain("## 作業ログ\n\n### 09:30〜10:00 メール");
  });
  it("予定の行を消す（Outlook の行も）", () => {
    const t = removePlan(text, { start: "10:00", end: "11:00", title: "定例" });
    expect(parsePlan(t).map((p) => p.title)).toEqual(["朝会"]);
    expect(() => removePlan(text, { start: "08:00", end: "09:00", title: "なし" })).toThrow();
  });
});

describe("0分のブロック", () => {
  it("始めた分のうちに終えても1分にする", () => {
    const t = startEntry("# d\n\n## 作業ログ\n", "10:00", { title: "A", meeting: false, related: null });
    expect(stopEntry(t, "10:00")).toContain("### 10:00〜10:01 A");
  });
});
