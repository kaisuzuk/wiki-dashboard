/**
 * 要確認の棚卸：要確認と仮の期限を過ぎたものを、直し方ごとのまとまりに分け、冒頭の管理情報を書き換えて片づける。
 */
import { addDays, ALIAS, daysBetween, DAYS, md, parseDate, type Item, type Status } from "./home";
import { ymd } from "./worklog";
import type { LintIssue } from "./api";

export type FixKind = "due" | "status" | "followUp" | "planned" | "lint";
/** lint のときは item の代わりにファイルと最初の行 */
export type Fix = { item: Pick<Item, "path" | "title">; note: string; line?: number; detail?: string };
export type FixGroup = { kind: FixKind; label: string; fixes: Fix[] };

export const FIX_LABEL: Record<FixKind, string> = {
  due: "期限を決める",
  status: "状態を付ける",
  followUp: "待ちを確かめる",
  planned: "予定日を決め直す",
  lint: "書き方を直す",
};
const ORDER: FixKind[] = ["due", "status", "followUp", "planned", "lint"];
const open = (i: Item) => i.status !== "done" && i.status !== "dropped";

/** 直し方ごとのまとまり（空のまとまりは出さない）。1件が複数のまとまりに入ることもある */
export function inventory(items: Item[], today: string, lint: LintIssue[] = []): FixGroup[] {
  const g: Record<FixKind, Fix[]> = { due: [], status: [], followUp: [], planned: [], lint: [] };
  // 書き方：上のまとまりで直せる規則（状態・期限・確認日・予定日）を除き、ファイルごとに1行
  const fixable = new Set(["状態", "期限", "予定日", "確認日"]);
  const byFile = new Map<string, LintIssue[]>();
  for (const i of lint) if (!fixable.has(i.rule) || !i.path.match(/^(2_projects|3_tasks)\//)) byFile.set(i.path, [...(byFile.get(i.path) ?? []), i]);
  const titles = new Map(items.map((i) => [i.path, i.title]));
  for (const [path, found] of byFile) {
    const first = found.find((i) => i.level === "error") ?? found[0];
    const title = titles.get(path) ?? path.split("/").pop()!.replace(/\.md$/i, "");
    g.lint.push({
      item: { path, title },
      note: found.length > 1 ? `${first.message}（ほか${found.length - 1}件）` : first.message,
      line: first.line,
      detail: found.map((i) => `${i.line}行目：${i.message}`).join("\n"),
    });
  }
  for (const i of items) {
    if (!i.statusRaw) g.status.push({ item: i, note: "状態が書かれていない" });
    else if (!i.status) g.status.push({ item: i, note: `状態「${i.statusRaw}」が読めない` });
    if (open(i)) {
      const due = i.fields["期限"];
      if (due && parseDate(due) === undefined) g.due.push({ item: i, note: due === "未確認" ? "期限が未確認" : `期限「${due}」が日付として読めない` });
      else if (i.due && i.dueTentative && i.due < today) g.due.push({ item: i, note: `仮の期限（${md(i.due)}）を過ぎた` });
      const plan = i.fields["予定日"];
      if (plan && parseDate(plan) === undefined) g.planned.push({ item: i, note: `予定日「${plan}」が日付として読めない` });
      else if (i.kind === "task" && i.status === "planned" && i.planned && i.planned < today) g.planned.push({ item: i, note: `予定日（${md(i.planned)}）を過ぎた` });
    }
    if (i.status === "waiting") {
      const quiet = daysBetween(i.lastActive, today);
      if (i.followUp && i.followUp <= today) g.followUp.push({ item: i, note: `確認日（${md(i.followUp)}）が来た${i.waitingFor ? `・${i.waitingFor}` : ""}` });
      else if (!i.followUp && quiet >= DAYS.waitingQuiet) g.followUp.push({ item: i, note: `${quiet}日 動きがない${i.waitingFor ? `・${i.waitingFor}` : ""}` });
    }
  }
  return ORDER.filter((k) => g[k].length).map((kind) => ({ kind, label: FIX_LABEL[kind], fixes: g[kind].sort((a, b) => a.item.title.localeCompare(b.item.title)) }));
}

/** 月末（今日が月末なら来月末） */
export function monthEnd(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const end = ymd(new Date(y, m, 0));
  return end === today ? ymd(new Date(y, m + 1, 0)) : end;
}

/** 1つの直し方：書く項目と値 */
export type Change = Record<string, string>;
export type Choice = { label: string; change: Change };

/** まとまりごとのボタン。date は日付の欄で選んだ日 */
export function choices(kind: FixKind, today: string): Choice[] {
  const tent = (d: string) => ({ 期限: `${d}（仮）` });
  switch (kind) {
    case "due":
      return [
        { label: "1週間後", change: tent(addDays(today, 7)) },
        { label: "2週間後", change: tent(addDays(today, 14)) },
        { label: "月末", change: tent(monthEnd(today)) },
        { label: "期限なし", change: { 期限: "なし" } },
      ];
    case "status":
      return (["planned", "doing", "waiting", "done", "dropped"] as Status[]).map((s) => ({ label: STATUS_JA[s], change: { 状態: s } }));
    case "followUp":
      return [
        { label: "1週間後に確認", change: { 確認日: addDays(today, 7) } },
        { label: "2週間後に確認", change: { 確認日: addDays(today, 14) } },
        { label: "進行中に戻す", change: { 状態: "doing" } },
        { label: "完了", change: { 状態: "done" } },
      ];
    case "lint":
      return [];
    case "planned":
      return [
        { label: "今日", change: { 予定日: today } },
        { label: "明日", change: { 予定日: addDays(today, 1) } },
        { label: "1週間後", change: { 予定日: addDays(today, 7) } },
        { label: "中止", change: { 状態: "dropped" } },
      ];
  }
}
const STATUS_JA: Record<Status, string> = { planned: "予定", doing: "進行中", waiting: "待ち", done: "完了", dropped: "中止" };

/** 日付の欄で選んだ日の書き方 */
export function dateChange(kind: FixKind, date: string): Change | null {
  if (kind === "due") return { 期限: `${date}（仮）` };
  if (kind === "followUp") return { 確認日: date };
  if (kind === "planned") return { 予定日: date };
  return null;
}

const LINE = /^(\s*[-*]\s+)([^:：\s][^:：]*?)(\s*[:：]\s*)(.*)$/;

/**
 * 冒頭（最初の `## ` より前）の管理情報 `- 項目: 値` を書き換える。別名（期日・ステータスなど）で書かれていればその行を、
 * なければ最後の項目の後ろ（項目がなければ題名の後ろ）に足す。
 */
export function setFields(text: string, change: Change): string {
  const lines = text.split("\n");
  let end = lines.findIndex((l) => /^## /.test(l));
  if (end < 0) end = lines.length;
  for (const [key, value] of Object.entries(change)) {
    let last = -1;
    let done = false;
    for (let n = 0; n < end; n++) {
      const m = LINE.exec(lines[n]);
      if (!m) continue;
      last = n;
      if ((ALIAS[m[2]] ?? m[2]) === key) {
        lines[n] = `${m[1]}${m[2]}${m[3]}${value}`;
        done = true;
        break;
      }
    }
    if (done) continue;
    if (last >= 0) {
      lines.splice(last + 1, 0, `- ${key}: ${value}`);
    } else {
      const h1 = lines.slice(0, end).findIndex((l) => /^# /.test(l));
      const at = h1 + 1;
      const add = h1 >= 0 ? ["", `- ${key}: ${value}`] : [`- ${key}: ${value}`];
      if (lines[at] !== undefined && lines[at].trim() !== "") add.push("");
      lines.splice(at, 0, ...add);
    }
    end += 1;
  }
  return lines.join("\n");
}
