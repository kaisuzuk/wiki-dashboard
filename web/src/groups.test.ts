import { describe, expect, it } from "vitest";
import { close, closeAll, closeEverywhere, cycle, nth, shift, toSide, focusGroup, focusedActive, isSplit, migrate, move, open, replaceOrOpen, splitActive, type Groups } from "./groups";

const H = "home";
const base = (): Groups => ({ tabs: ["a.md", "b.md"], active: "b.md" });

describe("エディターグループ（左右の分割）", () => {
  it("今のタブを右に分割すると、同じノートを右にも開いて右を選ぶ", () => {
    const v = splitActive(base(), H);
    expect(v.tabs).toEqual(["a.md", "b.md"]);
    expect(v.tabs2).toEqual(["b.md"]);
    expect(v.focus).toBe(1);
    expect(focusedActive(v)).toBe("b.md");
  });

  it("ホームは分割しない", () => {
    const v = { ...base(), active: H };
    expect(splitActive(v, H)).toBe(v);
  });

  it("ノートは選んでいるグループに開く", () => {
    const v = splitActive(base(), H);
    const r = open(v, "c.md", H);
    expect(r.tabs2).toEqual(["b.md", "c.md"]);
    expect(r.tabs).toEqual(["a.md", "b.md"]);
    const l = open(focusGroup(v, 0), "c.md", H);
    expect(l.tabs).toEqual(["a.md", "b.md", "c.md"]);
    expect(l.active).toBe("c.md");
  });

  it("分割していなければ右は選べない", () => {
    expect(focusGroup(base(), 1).focus).toBeUndefined();
  });

  it("右の最後のタブを閉じると分割が解ける", () => {
    const v = close(splitActive(base(), H), 1, "b.md", H);
    expect(isSplit(v)).toBe(false);
    expect(v.tabs2).toBeUndefined();
    expect(v.focus).toBe(0);
  });

  it("分割中に左の最後のタブを閉じると、右のタブを左に移して1つに戻る", () => {
    let v: Groups = { tabs: ["a.md"], active: "a.md", tabs2: ["b.md", "c.md"], active2: "c.md", focus: 0 };
    v = close(v, 0, "a.md", H);
    expect(v).toMatchObject({ tabs: ["b.md", "c.md"], active: "c.md", focus: 0 });
    expect(isSplit(v)).toBe(false);
  });

  it("閉じたタブの隣を表示し、左で残りがなければホーム", () => {
    expect(close(base(), 0, "b.md", H).active).toBe("a.md");
    expect(close({ tabs: ["a.md"], active: "a.md" }, 0, "a.md", H).active).toBe(H);
  });

  it("タブを右へ動かすと分割し、左にはホームが残る", () => {
    const v = move({ tabs: ["a.md"], active: "a.md" }, "a.md", 0, 1, H);
    expect(v).toMatchObject({ tabs: [], active: H, tabs2: ["a.md"], active2: "a.md", focus: 1 });
  });

  it("もう一方のタブの段に落とすとそちらへ移り、右が空になれば分割が解ける", () => {
    let v = splitActive(base(), H);
    v = move(v, "a.md", 0, 1, H, 0);
    expect(v.tabs).toEqual(["b.md"]);
    expect(v.tabs2).toEqual(["a.md", "b.md"]);
    v = move(v, "a.md", 1, 0, H);
    v = move(v, "b.md", 1, 0, H);
    expect(isSplit(v)).toBe(false);
    expect(v.tabs).toEqual(["a.md", "b.md"]); // 同じノートが両方にあれば1つにまとめる
  });

  it("同じグループの中では並べ替える", () => {
    const v = move({ tabs: ["a.md", "b.md", "c.md"], active: "a.md" }, "c.md", 0, 0, H, 0);
    expect(v.tabs).toEqual(["c.md", "a.md", "b.md"]);
    expect(move(v, "c.md", 0, 0, H, 3).tabs).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("同じ種類の比較タブは、あるグループで置き換える", () => {
    const v: Groups = { tabs: ["a.md"], active: "a.md", tabs2: ["diff:x"], active2: "diff:x", focus: 0 };
    const r = replaceOrOpen(v, "diff:y", (t) => t.startsWith("diff:"), H);
    expect(r.tabs2).toEqual(["diff:y"]);
    expect(r.focus).toBe(1);
    expect(closeEverywhere(r, "diff:y", H).tabs2).toBeUndefined();
  });

  it("前の形（secondary）を左右のグループに読み替える", () => {
    const v = migrate({ tabs: ["a.md", "b.md"], active: "a.md", secondary: "b.md" } as Groups & { secondary?: string });
    expect(v).toMatchObject({ tabs: ["a.md"], tabs2: ["b.md"], active2: "b.md" });
    expect("secondary" in v).toBe(false);
  });
});

describe("タブの操作（キー）", () => {
  const v = (): Groups => ({ tabs: ["a.md", "b.md", "c.md"], active: "b.md" });
  it("隣のタブへ。左のグループはホームも並びに入り、端から反対の端へ回る", () => {
    expect(cycle(v(), 1, H).active).toBe("c.md");
    expect(cycle({ ...v(), active: "c.md" }, 1, H).active).toBe(H);
    expect(cycle({ ...v(), active: H }, -1, H).active).toBe("c.md");
  });
  it("N 番目（1 はホーム）、越えたら最後", () => {
    expect(nth(v(), 1, H).active).toBe(H);
    expect(nth(v(), 3, H).active).toBe("b.md");
    expect(nth(v(), 99, H).active).toBe("c.md");
  });
  it("タブを左右にずらす", () => {
    expect(shift(v(), 1, H).tabs).toEqual(["a.md", "c.md", "b.md"]);
    expect(shift({ ...v(), active: "a.md" }, -1, H).tabs).toEqual(["a.md", "b.md", "c.md"]);
  });
  it("隣のグループへ移す（右がなければ分割）", () => {
    const r = toSide(v(), 1, H);
    expect(r.tabs).toEqual(["a.md", "c.md"]);
    expect(r.tabs2).toEqual(["b.md"]);
    const l = toSide(r, -1, H);
    expect(isSplit(l)).toBe(false);
    expect(l.tabs).toEqual(["a.md", "c.md", "b.md"]);
    expect(toSide({ ...v(), active: H }, 1, H).tabs2).toBeUndefined();
  });
  it("すべて閉じる", () => {
    expect(closeAll(v(), H)).toMatchObject({ tabs: [], active: H });
    const s = splitActive(v(), H);
    expect(isSplit(closeAll(s, H))).toBe(false);
    expect(closeAll(s, H).tabs).toEqual(["a.md", "b.md", "c.md"]);
    const left = closeAll(focusGroup(s, 0), H);
    expect(left).toMatchObject({ tabs: ["b.md"], active: "b.md" });
  });
});

describe("ファイルの名前を変えた・消したとき", () => {
  it("タブを付け替え、消したものは閉じる", async () => {
    const g = await import("./groups");
    const v = { tabs: ["a/x.md", "b.md"], active: "a/x.md", tabs2: ["a/y.md"], active2: "a/y.md", focus: 1 as const };
    const r = g.renameTabs(v, (t) => (t.startsWith("a/") ? "c/" + t.slice(2) : t));
    expect(r.tabs).toEqual(["c/x.md", "b.md"]);
    expect(r.active2).toBe("c/y.md");
    const d = g.closeWhere(r, (t) => t.startsWith("c/"), "home");
    expect(d.tabs).toEqual(["b.md"]);
    expect(d.tabs2).toBeUndefined();
  });
});
