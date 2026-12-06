import { describe, expect, it } from "vitest";
import { lanes, shortOverlaps } from "./components/Timeline";

type B = { top: number; h: number; real: number };
const blk = (top: number, real: number): B => ({ top, real, h: Math.max(real, 18) });
const lay = (items: B[]) => {
  const { bottom, pad, over } = shortOverlaps(items, (x) => x);
  return { lane: lanes(items, (x) => x.top, bottom), pad, over };
};

describe("lanes", () => {
  it("重ならないものは1列", () => {
    const a = blk(0, 60), b = blk(60, 60);
    const { lane } = lay([a, b]);
    expect(lane.get(a)).toEqual({ col: 0, cols: 1, span: 1 });
    expect(lane.get(b)).toEqual({ col: 0, cols: 1, span: 1 });
  });
  it("本当に重なるものは横に並べる", () => {
    const a = blk(0, 60), b = blk(30, 60);
    const { lane } = lay([a, b]);
    expect(lane.get(a)).toMatchObject({ col: 0, cols: 2 });
    expect(lane.get(b)).toMatchObject({ col: 1, cols: 2 });
  });
  it("短いもののすぐあとの長いものは幅いっぱいで、重なる分だけ中身を下げる", () => {
    const short = blk(0, 6), long = blk(6, 60);
    const { lane, pad, over } = lay([short, long]);
    expect(lane.get(long)).toMatchObject({ cols: 1 });
    expect(pad.get(long)).toBe(12);
    expect(over.has(short)).toBe(true);
  });
  it("短いものが続くときは横に並べる", () => {
    const a = blk(0, 6), b = blk(6, 6);
    const { lane, over } = lay([a, b]);
    expect(lane.get(b)).toMatchObject({ col: 1, cols: 2 });
    expect(over.size).toBe(0);
  });
  it("右の列に重なるものがなければ広げる", () => {
    const a = blk(0, 100), b = blk(0, 30), c = blk(40, 30), d = blk(80, 60);
    const { lane } = lay([a, b, c, d]);
    // d は a と重なるので2列目。a は b・c・d と重なるので広げない
    expect(lane.get(a)).toMatchObject({ col: 0, span: 1 });
    expect(lane.get(d)).toMatchObject({ col: 1, span: 1 });
  });
});
