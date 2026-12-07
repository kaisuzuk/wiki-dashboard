/**
 * Daily の「## 作業ログ」を読み書きする（F-38）。
 *
 * 時間ブロックの形：
 *   ### HH:MM〜HH:MM 作業名
 *
 *   - 種別: 会議        （会議のときだけ）
 *   - 関連: [名前](相対パス) か なし
 *   - 進捗: …
 *   - 残課題: …
 *
 * 記録中の作業は終了時刻のない見出し（`### HH:MM〜 作業名`）と `- 進捗: 作業中` で書き、終了時に時刻を入れる。
 * 進捗を入れずに終えたときは `未記入` にする。
 * 終了時刻が分からないまま閉じたものは `### HH:MM〜 作業名（終了時刻未記録）` で、記録中とは読まない。
 * 専用のデータファイルは持たず、記録中かどうかも Daily から読み取る。
 */

export const LOG_HEADING = "## 作業ログ";
const EMPTY = "未記入";
const WORKING = "作業中";
const UNKNOWN_END = "（終了時刻未記録）";
const HEADING = /^### (\d{1,2}:\d{2})\s*[〜～~\-–]\s*(\d{1,2}:\d{2})?(?:\s*(（終了時刻未記録）))?\s+(.+?)\s*$/;

/** 進捗・残課題が埋まっていない（未記入・記録中の「作業中」・空） */
export const unfilled = (v: string) => !v || v === EMPTY || v === WORKING;
const FIELD = /^- (種別|関連|進捗|残課題):\s*(.*)$/;

export type LogBlock = {
  start: string;
  end: string | null; // null は記録中か、終了時刻が分からないまま閉じたもの（endUnknown）
  /** 見出しに「（終了時刻未記録）」がある。記録中とは読まない */
  endUnknown: boolean;
  title: string;
  meeting: boolean;
  related: string;
  progress: string;
  remaining: string;
  /** 見出しの行番号と、ブロックの終わり（次の見出しの行、含まない） */
  line: number;
  endLine: number;
};

export type StartInput = { title: string; meeting: boolean; related: string | null };
export type StopInput = { progress?: string; remaining?: string; pause?: boolean };

export const PAUSED = "（中断）";
/** 「（中断）」を除いた作業名 */
export const baseTitle = (t: string) => t.replace(/\s*（中断）$/, "");
/** 割り込みの時間ブロックの作業名の頭 */
export const INTERRUPT = "割り込み：";
export const isInterrupt = (t: string) => t.startsWith(INTERRUPT) || t === "割り込み";

const pad = (n: number) => String(n).padStart(2, "0");

export function hhmm(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** ISO 週番号（月曜始まり、1月4日を含む週が第1週）と、その週の年。 */
export function isoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day); // その週の木曜日
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return { year: y, week };
}

/** その日の Daily のパス：1_daily/YYYY-WNN/YYYY-MM-DD.md */
export function dailyPath(d: Date): string {
  const { year, week } = isoWeek(d);
  return `1_daily/${year}-W${pad(week)}/${ymd(d)}.md`;
}

/** テンプレートから新しい Daily を作る。テンプレートがなければ3節だけの Daily にする。 */
export function newDaily(template: string | null, date: string): string {
  const t = template ?? "# {{date}}\n\n## 予定\n\n## 作業ログ\n\n## 下書き（M365 Copilot日報）\n";
  return t.replaceAll("{{date}}", date);
}

/** Daily から見た相対リンク。README.md は案件のフォルダー名で表す。 */
export function relatedLink(fromPath: string, target: string): string {
  const from = fromPath.split("/").slice(0, -1);
  const to = target.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const rel = [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
  const file = to[to.length - 1];
  const name = file.toLowerCase() === "readme.md" && to.length > 1 ? to[to.length - 2] : file.replace(/\.md$/i, "");
  const href = /[\s()]/.test(rel) ? `<${rel}>` : rel;
  return `[${name}](${href})`;
}

/** 関連のリンク（`[名前](相対パス)`）を、Wiki の中のパスに戻す。読めなければ null */
export function relatedPath(link: string, fromPath: string): string | null {
  const m = /\]\(<?([^)>]+)>?\)/.exec(link);
  if (!m || /^[a-z]+:/i.test(m[1])) return null;
  const out = fromPath.split("/").slice(0, -1);
  for (const part of decodeURI(m[1]).split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

/** 関連に書かれたリンクのパス（すべて、書かれた順） */
export function relatedPaths(related: string, fromPath: string): string[] {
  return [...related.matchAll(/\[[^\]]*\]\([^)]*\)/g)].map((m) => relatedPath(m[0], fromPath)).filter((p): p is string => p !== null);
}

/** 実績から開くノート：関連のタスクノート（3_tasks/）があればそれ、なければその Daily の時間ブロック */
export function blockTarget(b: LogBlock, dailyPath: string): { path: string; line?: number } {
  const task = relatedPaths(b.related, dailyPath).find((p) => p.startsWith("3_tasks/"));
  return task ? { path: task } : { path: dailyPath, line: b.line + 1 };
}

function section(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((l) => l.trim() === LOG_HEADING);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^## /.test(lines[end])) end++;
  return { start, end };
}

export function parseLog(text: string): LogBlock[] {
  const lines = text.split("\n");
  const sec = section(lines);
  if (!sec) return [];
  const blocks: LogBlock[] = [];
  for (let i = sec.start + 1; i < sec.end; i++) {
    const m = HEADING.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < sec.end && !/^#{1,3} /.test(lines[j])) j++;
    let title = m[4];
    const endUnknown = !m[2] && (!!m[3] || title.endsWith(UNKNOWN_END));
    if (title.endsWith(UNKNOWN_END)) title = title.slice(0, -UNKNOWN_END.length).trim();
    const b: LogBlock = { start: m[1], end: m[2] ?? null, endUnknown, title, meeting: false, related: "", progress: "", remaining: "", line: i, endLine: j };
    for (let k = i + 1; k < j; k++) {
      const f = FIELD.exec(lines[k]);
      if (!f) continue;
      if (f[1] === "種別") b.meeting = f[2].trim() === "会議";
      if (f[1] === "関連") b.related = f[2].trim();
      if (f[1] === "進捗") b.progress = f[2].trim();
      if (f[1] === "残課題") b.remaining = f[2].trim();
    }
    blocks.push(b);
    i = j - 1;
  }
  return blocks;
}

export function running(text: string): LogBlock | null {
  const open = parseLog(text).filter((b) => b.end === null && !b.endUnknown);
  return open[open.length - 1] ?? null;
}

/** 記録中の作業を終える。記録中がなければそのまま返す。 */
export function stopEntry(text: string, time: string, input: StopInput = {}): string {
  const b = running(text);
  if (!b) return text;
  const lines = text.split("\n");
  const title = input.pause && !b.title.endsWith(PAUSED) ? `${b.title}${PAUSED}` : b.title;
  const end = toMin(time) > toMin(b.start) ? time : fromMin(toMin(b.start) + 1); // 0分のブロックにしない
  lines[b.line] = `### ${b.start}〜${end} ${title}`;
  const set = (name: string, value: string | undefined) => {
    const v = value?.trim();
    if (!v) return;
    for (let k = b.line + 1; k < b.endLine; k++) {
      const f = FIELD.exec(lines[k]);
      if (f && f[1] === name) {
        lines[k] = `- ${name}: ${v}`;
        return;
      }
    }
    let last = b.line;
    for (let k = b.line + 1; k < b.endLine; k++) if (lines[k].startsWith("- ")) last = k;
    lines.splice(last + 1, 0, `- ${name}: ${v}`);
    b.endLine++;
  };
  set("進捗", input.progress || (b.progress === WORKING ? EMPTY : undefined));
  set("残課題", input.remaining);
  return lines.join("\n");
}

/** 新しい作業を始める。記録中の作業があれば、同じ時刻で終えてから始める。 */
export function startEntry(text: string, time: string, input: StartInput): string {
  const title = input.title.replace(/\s+/g, " ").trim();
  if (!title) throw new Error("作業名が空です");
  const lines = stopEntry(text, time).split("\n");
  const sec = ensureSection(lines);
  return insertBlock(lines, sec, sec.end, blockLines(time, null, title, input.meeting, input.related, WORKING, EMPTY));
}

/** 「## 作業ログ」の範囲。なければ下書きの節の前（なければ最後）に作る。 */
function ensureSection(lines: string[]): { start: number; end: number } {
  const sec = section(lines);
  if (sec) return sec;
  let at = lines.findIndex((l) => /^## 下書き/.test(l));
  if (at < 0) {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push("");
    at = lines.length;
  }
  lines.splice(at, 0, LOG_HEADING, "");
  return { start: at, end: at + 2 };
}

function blockLines(start: string, end: string | null, title: string, meeting: boolean, related: string | null, progress: string, remaining: string): string[] {
  return [
    `### ${start}〜${end ?? ""} ${title}`,
    "",
    ...(meeting ? ["- 種別: 会議"] : []),
    `- 関連: ${related ?? "なし"}`,
    `- 進捗: ${progress || EMPTY}`,
    `- 残課題: ${remaining || EMPTY}`,
  ];
}

/** at の行の前にブロックを入れる（前後に空行を1つずつ） */
function insertBlock(lines: string[], sec: { start: number; end: number }, at: number, block: string[]): string {
  let head = at;
  while (head > sec.start + 1 && lines[head - 1].trim() === "") head--;
  let tail = at;
  while (tail < sec.end && lines[tail].trim() === "") tail++;
  const rest = lines.slice(tail);
  const out = [...lines.slice(0, head), "", ...block, "", ...rest];
  if (rest.length === 0 && out[out.length - 1] !== "") out.push("");
  return out.join("\n");
}

export type EntryInput = { start: string; end: string; title: string; meeting: boolean; related: string | null; progress?: string; remaining?: string };

/** あとから時間ブロックを入れる。作業ログの中で開始時刻の順になる位置に置く。 */
export function addEntry(text: string, input: EntryInput): string {
  const title = input.title.replace(/\s+/g, " ").trim();
  if (!title) throw new Error("作業名が空です");
  const lines = text.split("\n");
  const sec = ensureSection(lines);
  const after = parseLog(lines.join("\n")).find((b) => toMin(b.start) > toMin(input.start));
  return insertBlock(lines, sec, after ? after.line : sec.end, blockLines(input.start, input.end, title, input.meeting, input.related, input.progress ?? "", input.remaining ?? ""));
}

// --- 予定 ---

export type PlanItem = { start: string; end: string | null; title: string; outlook: boolean };

const PLAN_LINE = /^\s*[-*+] (?:\[[ xX]\] )?(\d{1,2}[:：]\d{2})(?:\s*[〜～~\-–]\s*(\d{1,2}[:：]\d{2}))?\s+(.+?)\s*$/;
const OUTLOOK = /\s*（Outlook）$/;

/** 「## 予定」節の `- HH:MM〜HH:MM タイトル` を読む。時刻のない行は飛ばす。 */
export function parsePlan(text: string): PlanItem[] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === "## 予定");
  if (start < 0) return [];
  const items: PlanItem[] = [];
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
    const m = PLAN_LINE.exec(lines[i]);
    if (!m) continue;
    const t = (v: string) => fromMin(toMin(v.replace("：", ":")));
    items.push({ start: t(m[1]), end: m[2] ? t(m[2]) : null, title: m[3].replace(OUTLOOK, ""), outlook: OUTLOOK.test(m[3]) });
  }
  return items.sort((a, b) => toMin(a.start) - toMin(b.start));
}

/** 「## 予定」に `- HH:MM〜HH:MM タイトル` を足す。時刻の順になる位置に置き、節がなければ作る。 */
export function addPlan(text: string, start: string, end: string, title: string): string {
  const t = title.replace(/\s+/g, " ").trim();
  if (!t) throw new Error("予定の名前が空です");
  const lines = text.split("\n");
  const line = `- ${start}〜${end} ${t}`;
  let at = lines.findIndex((l) => l.trim() === "## 予定");
  if (at < 0) {
    const h1 = lines.findIndex((l) => /^# /.test(l));
    const pos = h1 >= 0 ? h1 + 1 : 0;
    lines.splice(pos, 0, "", "## 予定", "", line);
    return lines.join("\n");
  }
  let end2 = at + 1;
  while (end2 < lines.length && !/^## /.test(lines[end2])) end2++;
  let pos = -1;
  let last = at;
  for (let i = at + 1; i < end2; i++) {
    const m = PLAN_LINE.exec(lines[i]);
    if (lines[i].trim()) last = i;
    if (m && pos < 0 && toMin(m[1].replace("：", ":")) > toMin(start)) pos = i;
  }
  if (pos < 0) pos = last + 1;
  if (pos === at + 1 && lines[pos]?.trim() === "") pos++;
  lines.splice(pos, 0, ...(lines[pos] !== undefined && /^## /.test(lines[pos]) ? [line, ""] : [line]));
  return lines.join("\n");
}

// --- 時刻 ---

export function toMin(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function fromMin(m: number): string {
  const c = Math.max(0, Math.min(24 * 60 - 1, Math.round(m)));
  return `${pad(Math.floor(c / 60))}:${pad(c % 60)}`;
}

/** 時間ブロックの開始・終了時刻を書き換える。ブロックは元の開始・終了・作業名で探す。 */
export function retime(text: string, target: { start: string; end: string | null; title: string }, start: string, end: string | null): string {
  const b = parseLog(text).find((x) => x.start === target.start && x.end === target.end && x.title === target.title);
  if (!b) throw new Error("ブロックが見つかりません");
  const lines = text.split("\n");
  lines[b.line] = end === null && b.endUnknown ? `### ${start}〜 ${b.title}${UNKNOWN_END}` : `### ${start}〜${end ?? ""} ${b.title}`;
  return lines.join("\n");
}

/** 時間ブロックを消す（見出しから次の見出しの前まで）。ブロックは開始・終了・作業名で探す。 */
export function removeEntry(text: string, target: { start: string; end: string | null; title: string }): string {
  const b = parseLog(text).find((x) => x.start === target.start && x.end === target.end && x.title === target.title);
  if (!b) throw new Error("ブロックが見つかりません");
  const lines = text.split("\n");
  lines.splice(b.line, b.endLine - b.line);
  return lines.join("\n");
}

/** 「## 予定」の行を消す。開始・終了・タイトルで探す。 */
export function removePlan(text: string, target: { start: string; end: string | null; title: string }): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trim() === "## 予定");
  for (let i = at + 1; at >= 0 && i < lines.length && !/^## /.test(lines[i]); i++) {
    const m = PLAN_LINE.exec(lines[i]);
    if (!m) continue;
    const t = (v: string) => fromMin(toMin(v.replace("：", ":")));
    if (t(m[1]) === target.start && (m[2] ? t(m[2]) : null) === target.end && m[3].replace(OUTLOOK, "") === target.title) {
      lines.splice(i, 1);
      return lines.join("\n");
    }
  }
  throw new Error("予定が見つかりません");
}
