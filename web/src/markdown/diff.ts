/**
 * Markdown の差分を、整形表示のまま見せる（F-14）。追加は＋の青、削除は−のオレンジ。
 *
 * 比べる単位：最上位のブロック（見出し・段落・コードなど）。箇条書きは1行ずつ、表は1行ずつに分ける
 * （1項目だけ変わったときに、箇条書き全体が消えて足されたように見えないようにする）。
 * 前後で対になる変更（1つ消えて1つ足された似た単位）は、変わった語にも印を付ける。
 */
import { createMarkdown, type ImageSrc } from "./blocks";

/** ln：Markdown 以外のファイルで、前（削除）か後の本文の何行目か（0始まり。色付けに使う） */
export type Unit = { source: string; html: string; indent: number; kind: string; ln?: number };
export type Op = { op: "same" | "del" | "add"; unit: Unit };

const md = createMarkdown();
const MARK_ON = "\uE000";
const MARK_OFF = "\uE001";

function render(source: string, env: Record<string, unknown>): string {
  return md.render(source, env);
}

/** 本文を比べる単位に分ける。 */
export function toUnits(text: string, imageSrc?: ImageSrc): Unit[] {
  const env = { imageSrc };
  const tokens = md.parse(text, env);
  const lines = text.split("\n");
  const out: Unit[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.level !== 0 || !t.map) {
      i++;
      continue;
    }
    let j = i;
    if (t.nesting === 1) {
      let depth = 0;
      for (; j < tokens.length; j++) {
        depth += tokens[j].nesting;
        if (depth === 0) break;
      }
    }
    const [start, end] = t.map;
    const src = lines.slice(start, end);
    while (src.length && src[src.length - 1].trim() === "") src.pop();
    if (t.type === "bullet_list_open" || t.type === "ordered_list_open") {
      for (const line of src) {
        if (line.trim() === "") continue;
        const indent = line.length - line.trimStart().length;
        out.push({ source: line, html: "", indent, kind: "list" });
      }
    } else if (t.type === "table_open" && src.length >= 2) {
      out.push({ source: `${src[0]}\n${src[1]}`, html: "", indent: 0, kind: "thead" });
      for (const row of src.slice(2)) out.push({ source: row, html: "", indent: 0, kind: `trow:${src[0]}\n${src[1]}` });
    } else {
      out.push({ source: src.join("\n"), html: "", indent: 0, kind: t.type });
    }
    i = j + 1;
  }
  for (const u of out) u.html = renderUnit(u, u.source, env);
  return out;
}

function renderUnit(u: Unit, source: string, env: Record<string, unknown>): string {
  if (u.kind === "list") return render(source.trimStart(), env);
  if (u.kind.startsWith("trow:")) return render(`${u.kind.slice(5)}\n${source}`, env).replace(/<thead>[\s\S]*?<\/thead>/, "");
  return render(source, env);
}

/** 最長共通部分列で、同じ・削除・追加の並びを作る。 */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): ("same" | "del" | "add")[] {
  // 前後の同じ部分は先に除く
  let pre = 0;
  while (pre < a.length && pre < b.length && eq(a[pre], b[pre])) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && eq(a[a.length - 1 - suf], b[b.length - 1 - suf])) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const mid: ("same" | "del" | "add")[] = [];
  if (A.length * B.length > 4_000_000) {
    A.forEach(() => mid.push("del"));
    B.forEach(() => mid.push("add"));
  } else {
    const n = A.length;
    const m = B.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let x = n - 1; x >= 0; x--)
      for (let y = m - 1; y >= 0; y--) dp[x][y] = eq(A[x], B[y]) ? dp[x + 1][y + 1] + 1 : Math.max(dp[x + 1][y], dp[x][y + 1]);
    let x = 0;
    let y = 0;
    while (x < n || y < m) {
      if (x < n && y < m && eq(A[x], B[y])) {
        mid.push("same");
        x++;
        y++;
      } else if (x < n && (y === m || dp[x + 1][y] >= dp[x][y + 1])) {
        mid.push("del"); // 同じ長さなら削除を先に並べる
        x++;
      } else {
        mid.push("add");
        y++;
      }
    }
  }
  return [...Array(pre).fill("same"), ...mid, ...Array(suf).fill("same")];
}

const norm = (s: string) => s.replace(/[ \t]+$/gm, "");

/** 前と後の本文から、表示する並びを作る。 */
export function diffUnits(before: Unit[], after: Unit[], imageSrc?: ImageSrc): Op[] {
  const steps = lcs(before, after, (x, y) => x.kind === y.kind && norm(x.source) === norm(y.source));
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  for (const s of steps) {
    if (s === "same") {
      ops.push({ op: "same", unit: after[j] });
      i++;
      j++;
    } else if (s === "del") ops.push({ op: "del", unit: before[i++] });
    else ops.push({ op: "add", unit: after[j++] });
  }
  return markWords(ops, { imageSrc });
}

/** Markdown 以外のファイル（コード）は1行ずつ比べる。表示はソースだけ。 */
export function diffLines(before: string | null, after: string | null): Op[] {
  const units = (t: string | null): Unit[] =>
    t === null || t === "" ? [] : t.replace(/\n$/, "").split("\n").map((source, ln) => ({ source: source || " ", html: "", indent: 0, kind: "line", ln }));
  const a = units(before);
  const b = units(after);
  const steps = lcs(a, b, (x, y) => x.source.trimEnd() === y.source.trimEnd());
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  for (const s of steps) {
    if (s === "same") {
      ops.push({ op: "same", unit: b[j] });
      i++;
      j++;
    } else if (s === "del") ops.push({ op: "del", unit: a[i++] });
    else ops.push({ op: "add", unit: b[j++] });
  }
  return ops;
}

const TOKEN = /[\p{L}\p{N}_]+|\s+|./gsu;
const ASCII_WORD = /^[A-Za-z0-9_]+$/;

function tokens(s: string): string[] {
  // 日本語は1文字ずつ、英数字は語ごと
  return (s.match(TOKEN) ?? []).flatMap((t) => (ASCII_WORD.test(t) || /^\s+$/.test(t) ? [t] : [...t]));
}

/** 変わった語を印で囲んだ前後の本文。似ていなければ null。 */
export function wordMarks(a: string, b: string): [string, string] | null {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length * tb.length > 1_000_000) return null;
  const steps = lcs(ta, tb, (x, y) => x === y);
  let same = 0;
  let i = 0;
  let j = 0;
  let outA = "";
  let outB = "";
  let inA = false;
  let inB = false;
  for (const s of steps) {
    if (s === "same") {
      if (inA) (outA += MARK_OFF), (inA = false);
      if (inB) (outB += MARK_OFF), (inB = false);
      same += ta[i].trim() ? ta[i].length : 0;
      outA += ta[i++];
      outB += tb[j++];
    } else if (s === "del") {
      const t = ta[i++];
      if (!inA && t.trim()) (outA += MARK_ON), (inA = true);
      outA += t;
    } else {
      const t = tb[j++];
      if (!inB && t.trim()) (outB += MARK_ON), (inB = true);
      outB += t;
    }
  }
  if (inA) outA += MARK_OFF;
  if (inB) outB += MARK_OFF;
  const size = Math.max(a.replace(/\s/g, "").length, b.replace(/\s/g, "").length, 1);
  return same / size >= 0.4 ? [outA, outB] : null;
}

/** 印を HTML の span に変える。タグの中に入った印は消す。 */
function applyMarks(html: string, cls: string): string {
  return html
    .replace(/<[^>]*>/g, (tag) => tag.replace(/[\uE000\uE001]|%EE%80%8[01]/gi, ""))
    .replaceAll(MARK_ON, `<span class="${cls}">`)
    .replaceAll(MARK_OFF, "</span>");
}

/** 並んだ削除と追加を前から対にして、似ていれば変わった語に印を付ける。 */
function markWords(ops: Op[], env: Record<string, unknown>): Op[] {
  const out = ops.slice();
  let k = 0;
  while (k < out.length) {
    if (out[k].op !== "del") {
      k++;
      continue;
    }
    let d = k;
    while (d < out.length && out[d].op === "del") d++;
    let a = d;
    while (a < out.length && out[a].op === "add") a++;
    const dels = out.slice(k, d);
    const adds = out.slice(d, a);
    for (let p = 0; p < Math.min(dels.length, adds.length); p++) {
      const x = dels[p].unit;
      const y = adds[p].unit;
      if (x.kind !== y.kind || x.kind === "fence" || x.kind === "code_block") continue;
      const marks = wordMarks(x.source, y.source);
      if (!marks) continue;
      out[k + p] = { op: "del", unit: { ...x, html: applyMarks(renderUnit(x, marks[0], env), "dw-del") } };
      out[d + p] = { op: "add", unit: { ...y, html: applyMarks(renderUnit(y, marks[1], env), "dw-add") } };
    }
    k = a;
  }
  return out;
}

export function diffText(before: string | null, after: string | null, imageSrc?: ImageSrc): Op[] {
  return diffUnits(toUnits(before ?? "", imageSrc), toUnits(after ?? "", imageSrc), imageSrc);
}

/** 変わらない部分を前後 context 個を残してまとめる。 */
export type Shown = { kind: "op"; op: Op } | { kind: "gap"; ops: Op[] };
export function collapse(ops: Op[], context = 2): Shown[] {
  const near = ops.map(() => false);
  ops.forEach((o, i) => {
    if (o.op === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) near[k] = true;
  });
  const out: Shown[] = [];
  let gap: Op[] = [];
  ops.forEach((o, i) => {
    if (o.op !== "same" || near[i]) {
      if (gap.length) out.push(gap.length === 1 ? { kind: "op", op: gap[0] } : { kind: "gap", ops: gap });
      gap = [];
      out.push({ kind: "op", op: o });
    } else gap.push(o);
  });
  if (gap.length) out.push(gap.length === 1 ? { kind: "op", op: gap[0] } : { kind: "gap", ops: gap });
  return out;
}

/** 左右に並べる行。削除と追加の並びは前から対にして同じ行に置く。 */
export type Row = { left: Op | null; right: Op | null; same: boolean };
export function toRows(ops: Op[]): Row[] {
  const rows: Row[] = [];
  let k = 0;
  while (k < ops.length) {
    const o = ops[k];
    if (o.op === "same") {
      rows.push({ left: o, right: o, same: true });
      k++;
      continue;
    }
    const dels: Op[] = [];
    const adds: Op[] = [];
    while (k < ops.length && ops[k].op === "del") dels.push(ops[k++]);
    while (k < ops.length && ops[k].op === "add") adds.push(ops[k++]);
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null, same: false });
  }
  return rows;
}

/** 変わらない行を、変わった行の前後 context 個を残してまとめる。 */
export type Folded<T> = { kind: "item"; item: T } | { kind: "gap"; items: T[] };
export function fold<T>(items: T[], isSame: (t: T) => boolean, context = 2): Folded<T>[] {
  const near = items.map(() => false);
  items.forEach((t, i) => {
    if (isSame(t)) return;
    for (let k = Math.max(0, i - context); k <= Math.min(items.length - 1, i + context); k++) near[k] = true;
  });
  const out: Folded<T>[] = [];
  let gap: T[] = [];
  const flush = () => {
    if (gap.length === 1) out.push({ kind: "item", item: gap[0] });
    else if (gap.length) out.push({ kind: "gap", items: gap });
    gap = [];
  };
  items.forEach((t, i) => {
    if (!isSame(t) || near[i]) {
      flush();
      out.push({ kind: "item", item: t });
    } else gap.push(t);
  });
  flush();
  return out;
}
