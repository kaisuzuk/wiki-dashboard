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
 * 記録中の作業は終了時刻のない見出し（`### HH:MM〜 作業名`）で書き、終了時に時刻を入れる。
 * 専用のデータファイルは持たず、記録中かどうかも Daily から読み取る。
 */

export const LOG_HEADING = "## 作業ログ";
const EMPTY = "未記入";
const HEADING = /^### (\d{1,2}:\d{2})\s*[〜～~\-–]\s*(\d{1,2}:\d{2})?\s+(.+?)\s*$/;
const FIELD = /^- (種別|関連|進捗|残課題):\s*(.*)$/;

export type LogBlock = {
  start: string;
  end: string | null; // null は記録中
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
    const b: LogBlock = { start: m[1], end: m[2] ?? null, title: m[3], meeting: false, related: "", progress: "", remaining: "", line: i, endLine: j };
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
  const open = parseLog(text).filter((b) => b.end === null);
  return open[open.length - 1] ?? null;
}

/** 記録中の作業を終える。記録中がなければそのまま返す。 */
export function stopEntry(text: string, time: string, input: StopInput = {}): string {
  const b = running(text);
  if (!b) return text;
  const lines = text.split("\n");
  const title = input.pause && !b.title.endsWith(PAUSED) ? `${b.title}${PAUSED}` : b.title;
  lines[b.line] = `### ${b.start}〜${time} ${title}`;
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
  set("進捗", input.progress);
  set("残課題", input.remaining);
  return lines.join("\n");
}

/** 新しい作業を始める。記録中の作業があれば、同じ時刻で終えてから始める。 */
export function startEntry(text: string, time: string, input: StartInput): string {
  const title = input.title.replace(/\s+/g, " ").trim();
  if (!title) throw new Error("作業名が空です");
  const lines = stopEntry(text, time).split("\n");
  let sec = section(lines);
  if (!sec) {
    // 「## 作業ログ」がなければ、下書きの節の前（なければ最後）に作る
    let at = lines.findIndex((l) => /^## 下書き/.test(l));
    if (at < 0) {
      while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
      lines.push("");
      at = lines.length;
    }
    lines.splice(at, 0, LOG_HEADING, "");
    sec = { start: at, end: at + 2 };
  }
  let end = sec.end;
  while (end > sec.start + 1 && lines[end - 1].trim() === "") end--;
  const block = [
    "",
    `### ${time}〜 ${title}`,
    "",
    ...(input.meeting ? ["- 種別: 会議"] : []),
    `- 関連: ${input.related ?? "なし"}`,
    `- 進捗: ${EMPTY}`,
    `- 残課題: ${EMPTY}`,
    "",
  ];
  const rest = lines.slice(sec.end);
  const head = lines.slice(0, end);
  const out = [...head, ...block, ...rest];
  if (rest.length === 0 && out[out.length - 1] !== "") out.push("");
  return out.join("\n");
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
  lines[b.line] = `### ${start}〜${end ?? ""} ${b.title}`;
  return lines.join("\n");
}
