/**
 * ホーム（案C）の6区分の集計（F-41）。
 *
 * Task と案件は、冒頭（最初の `## ` より前）の箇条書き `- 項目: 値` で管理情報を持つ。
 *   - 状態:   planned / doing / waiting / done / dropped（未着手・進行中・待ち・完了・中止も読む）
 *   - 期限:   YYYY-MM-DD（YYYY/MM/DD も読む）。`YYYY-MM-DD（仮）` は仮の期限、`なし`・`なし（理由）` は期限なし
 *   - 予定日: その日に手を付けるつもりの日
 *   - 案件:   タスクが属する案件へのリンク
 *   - 待ち:   誰の・何の返事を待っているか
 *   - 確認日: 待ちの相手に確認し直す日（次回確認日も読む）
 *
 * 判定の条件と日数は RULES にまとめ、画面の「判定の条件」にもそのまま出す。
 */
import { resolveLink } from "./markdown/blocks";
import { parseLog, ymd } from "./worklog";

export type HomeFile = { path: string; text: string; mtime: number };

export type Status = "planned" | "doing" | "waiting" | "done" | "dropped";
export type Item = {
  kind: "task" | "project";
  path: string;
  title: string;
  fields: Record<string, string>;
  /** 読み取れた状態。書いていない・読めないときは null（raw に元の値） */
  status: Status | null;
  statusRaw: string;
  due: string | null;
  /** 期限が `YYYY-MM-DD（仮）` */
  dueTentative: boolean;
  planned: string | null;
  followUp: string | null;
  waitingFor: string;
  project: string | null; // 案件の README のパス
  /** 最後に手を動かした日：作業ログに出てきた最後の日。出てこなければファイルの更新日 */
  lastActive: string;
  /** 作業ログに出てきた最後の日。出てこなければ null */
  lastLogged: string | null;
  loggedToday: boolean;
};

export type SectionKey = "now" | "due" | "waiting" | "stalled" | "projects" | "check";
export type Entry = {
  item: Item;
  note: string;
  level?: "warn" | "ok";
  /** 期限・停滞・待ちの日数（期限は今日からの日数、過ぎていればマイナス） */
  days?: number;
  /** 案件のタスクの進み具合 */
  progress?: { done: number; total: number; next: string | null };
}
export type Section = { key: SectionKey; label: string; entries: Entry[] };

/** 判定に使う日数 */
export const DAYS = { due: 7, stalled: 7, waitingQuiet: 7, dailyLookback: 60 };

/** 区分ごとの判定の条件（画面にそのまま出す） */
export const RULES: Record<SectionKey, { label: string; rule: string }> = {
  now: { label: "今やること", rule: "状態が doing のタスクと、状態が planned で予定日が今日のタスク" },
  due: { label: "期限", rule: `完了・中止していないタスクと案件のうち、期限が${DAYS.due}日以内か過ぎているもの（期限の近い順）` },
  waiting: { label: "他者待ち", rule: "状態が waiting のタスクと案件（待ちの相手と、待ち始めてからの日数を出す）" },
  stalled: { label: "停滞", rule: `状態が doing のタスクのうち、作業ログに${DAYS.stalled}日以上出てこないもの（作業ログに一度も出ていなければファイルの更新日で数える）` },
  projects: { label: "動いている案件", rule: "状態が doing の案件（残っているタスクの数と、いちばん近い期限を出す）" },
  check: {
    label: "要確認",
    rule: `確認日が来た待ち、確認日がなく${DAYS.waitingQuiet}日以上動きのない待ち、予定日を過ぎた planned、状態が書かれていないか読めないもの、期限・予定日の日付が読めないもの`,
  },
};
export const ORDER: SectionKey[] = ["now", "due", "waiting", "stalled", "projects", "check"];

const FIELD = /^[-*]\s+([^:：\s][^:：]*?)\s*[:：]\s*(.*)$/;
export const ALIAS: Record<string, string> = {
  ステータス: "状態",
  期日: "期限",
  締切: "期限",
  締め切り: "期限",
  プロジェクト: "案件",
  待ち先: "待ち",
  待ち相手: "待ち",
  次回確認日: "確認日",
};
const STATUS: Record<string, Status> = {
  planned: "planned",
  todo: "planned",
  未着手: "planned",
  予定: "planned",
  doing: "doing",
  active: "doing",
  進行中: "doing",
  作業中: "doing",
  対応中: "doing",
  waiting: "waiting",
  待ち: "waiting",
  done: "done",
  完了: "done",
  dropped: "dropped",
  中止: "dropped",
};
export const STATUS_LABEL: Record<Status, string> = { planned: "予定", doing: "進行中", waiting: "待ち", done: "完了", dropped: "中止" };

/** 冒頭の管理情報（H1 の後、最初の `## ` まで）とタイトル */
export function readMeta(text: string): { title: string | null; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  let title: string | null = null;
  for (const line of text.split("\n")) {
    if (/^## /.test(line)) break;
    const h = /^# (.+)$/.exec(line);
    if (h && title === null) {
      title = h[1].trim();
      continue;
    }
    const m = FIELD.exec(line.trim());
    if (!m) continue;
    const key = ALIAS[m[1]] ?? m[1];
    if (!(key in fields)) fields[key] = m[2].trim();
  }
  return { title, fields };
}

/** 2026-12-04 / 2026/12/4 を YYYY-MM-DD にする。空・`なし`・`なし（理由）` なら null、読めなければ undefined。 */
export function parseDate(v: string | undefined): string | null | undefined {
  if (!v || v === "-" || /^なし(\s*[（(].*)?$/.test(v.trim())) return null;
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(v.trim());
  if (!m) return undefined;
  return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
}

const LINK = /\[[^\]]*\]\(\s*<?([^)>]+)>?\s*\)/g;
function links(from: string, value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(LINK)) {
    const p = resolveLink(from, m[1].trim());
    if (p) out.push(p);
  }
  return out;
}

const fileTitle = (path: string) => {
  const parts = path.split("/");
  const f = parts[parts.length - 1];
  return f.toLowerCase() === "readme.md" && parts.length > 1 ? parts[parts.length - 2] : f.replace(/\.md$/i, "");
};

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return ymd(new Date(y, m - 1, d + n));
}
export function daysBetween(from: string, to: string): number {
  const [a, b] = [from, to].map((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86400000);
}

const DAILY = /^1_daily\/.*?(\d{4}-\d{2}-\d{2})\.md$/;

/** ファイルから Task と案件を読み、作業ログから最後に手を動かした日を付ける。 */
export function readItems(files: HomeFile[], today: string): Item[] {
  // 作業ログ：関連のリンク先と作業名ごとに、出てきた最後の日
  const lastLog = new Map<string, string>();
  const bump = (key: string, date: string) => {
    if ((lastLog.get(key) ?? "") < date) lastLog.set(key, date);
  };
  for (const f of files) {
    const d = DAILY.exec(f.path);
    if (!d || d[1] > today) continue;
    for (const b of parseLog(f.text)) {
      for (const p of links(f.path, b.related)) bump(p, d[1]);
      bump(`title:${b.title.replace(/\s*（中断）$/, "")}`, d[1]);
    }
  }

  const items: Item[] = [];
  for (const f of files) {
    const kind = f.path.startsWith("3_tasks/") ? "task" : f.path.startsWith("2_projects/") ? "project" : null;
    if (!kind) continue;
    const { title, fields } = readMeta(f.text);
    const name = title ?? fileTitle(f.path);
    const raw = fields["状態"] ?? "";
    const status = STATUS[raw.toLowerCase()] ?? null;
    const projectLink = fields["案件"] ? links(f.path, fields["案件"])[0] ?? null : null;
    const logged = [lastLog.get(f.path), lastLog.get(`title:${name}`)].filter((x): x is string => !!x).sort().pop();
    const updated = ymd(new Date(f.mtime * 1000));
    items.push({
      kind,
      path: f.path,
      title: name,
      fields,
      status,
      statusRaw: raw,
      due: parseDate(fields["期限"]) ?? null,
      dueTentative: /^\S+\s*[（(]仮[)）]/.test(fields["期限"] ?? ""),
      planned: parseDate(fields["予定日"]) ?? null,
      followUp: parseDate(fields["確認日"]) ?? null,
      waitingFor: fields["待ち"] ?? "",
      project: projectLink,
      lastActive: logged ?? (updated > today ? today : updated),
      lastLogged: logged ?? null,
      loggedToday: logged === today,
    });
  }
  return items;
}

/** MM/DD */
export const md = (d: string) => d.slice(5).replace("-", "/");

const open = (i: Item) => i.status !== "done" && i.status !== "dropped";

/** 期限の表示。仮の期限には「仮」を付ける */
export const dueLabel = (i: Item) => `${md(i.due!)}${i.dueTentative ? "（仮）" : ""}`;

function dueNote(i: Item, today: string): { note: string; level?: "warn" } {
  const d = daysBetween(today, i.due!);
  if (d < 0) return { note: i.dueTentative ? `仮の期限を${-d}日過ぎた` : `期限切れ ${-d}日`, level: "warn" };
  if (d === 0) return { note: i.dueTentative ? "今日が仮の期限" : "今日が期限", level: "warn" };
  return { note: `あと${d}日（${dueLabel(i)}）` };
}

const byDue = (a: Entry, b: Entry) => (a.item.due ?? "9999").localeCompare(b.item.due ?? "9999") || a.item.title.localeCompare(b.item.title);

/** 6区分に分ける。1つのタスクが複数の区分に入ることもある。 */
export function classify(items: Item[], today: string): Section[] {
  const s: Record<SectionKey, Entry[]> = { now: [], due: [], waiting: [], stalled: [], projects: [], check: [] };
  const tasks = items.filter((i) => i.kind === "task");

  for (const i of items) {
    const isTask = i.kind === "task";
    // 今やること
    if (isTask && (i.status === "doing" || (i.status === "planned" && i.planned === today))) {
      const why = i.status === "doing" ? "進行中" : "予定日が今日";
      s.now.push({ item: i, note: i.due ? `${why} · 期限 ${dueLabel(i)}` : why });
    }
    // 期限
    if (open(i) && i.due && i.due <= addDays(today, DAYS.due)) s.due.push({ item: i, ...dueNote(i, today), days: daysBetween(today, i.due) });
    // 他者待ち
    if (i.status === "waiting") {
      const days = daysBetween(i.lastActive, today);
      s.waiting.push({ item: i, note: `${i.waitingFor || "待ちの相手が未記入"} · 最後の動きから${days}日`, days });
    }
    // 停滞
    if (isTask && i.status === "doing") {
      const days = daysBetween(i.lastActive, today);
      if (days >= DAYS.stalled) s.stalled.push({ item: i, note: `${days}日 手が止まっている（最後 ${md(i.lastActive)}）`, level: "warn", days });
    }
    // 動いている案件
    if (!isTask && i.status === "doing") {
      const all = tasks.filter((t) => t.project === i.path && t.status !== "dropped");
      const mine = all.filter(open);
      const next = mine.map((t) => t.due).filter((d): d is string => !!d).sort()[0] ?? null;
      s.projects.push({
        item: i,
        note: `残りタスク ${mine.length}件${next ? ` · 次の期限 ${md(next)}` : ""}`,
        progress: { done: all.length - mine.length, total: all.length, next },
      });
    }
    // 要確認
    const reasons: string[] = [];
    if (!i.statusRaw) reasons.push("状態が書かれていない");
    else if (!i.status) reasons.push(`状態「${i.statusRaw}」が読めない`);
    if (open(i) && i.fields["期限"] && parseDate(i.fields["期限"]) === undefined)
      reasons.push(i.fields["期限"] === "未確認" ? "期限が未確認" : `期限「${i.fields["期限"]}」が日付として読めない`);
    if (open(i) && i.fields["予定日"] && parseDate(i.fields["予定日"]) === undefined) reasons.push(`予定日「${i.fields["予定日"]}」が日付として読めない`);
    if (i.status === "waiting") {
      if (i.followUp && i.followUp <= today) reasons.push(`確認日（${md(i.followUp)}）が来た`);
      else if (!i.followUp && daysBetween(i.lastActive, today) >= DAYS.waitingQuiet) reasons.push(`${daysBetween(i.lastActive, today)}日 動きがない待ち`);
    }
    if (isTask && i.status === "planned" && i.planned && i.planned < today) reasons.push(`予定日（${md(i.planned)}）を過ぎた`);
    if (reasons.length) s.check.push({ item: i, note: reasons.join("、"), level: "warn" });
  }
  s.now.sort(byDue);
  s.due.sort(byDue);
  s.stalled.sort((a, b) => a.item.lastActive.localeCompare(b.item.lastActive));
  s.projects.sort(byDue);
  return ORDER.map((key) => ({ key, label: RULES[key].label, entries: s[key] }));
}

/** 今日のタスク：今やること・今日が期限・今日の作業ログに出てきたタスク（完了したものも） */
export function todayTasks(items: Item[], today: string): Item[] {
  const rank = (i: Item) => (i.status === "doing" ? 0 : i.status === "planned" ? 1 : i.status === "waiting" ? 2 : 3);
  return items
    .filter(
      (i) =>
        i.kind === "task" &&
        ((open(i) && (i.status === "doing" || i.planned === today || i.due === today)) || i.loggedToday),
    )
    .sort((a, b) => rank(a) - rank(b) || (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.title.localeCompare(b.title));
}

/**
 * ホームの1行。note は全文（マウスを置くと出す）。行には題名・sub（薄い補足）・right（右端の期限など）を出す。
 * level は right の強さ（late＝注意の色、soon＝太字）。group は先に片づけるのまとまり。
 */
export type Line = { item: Item; note: string; warn: boolean; sub?: string; right?: string; level?: "late" | "soon"; group?: string };
export type Triage = {
  /** 今日やる：今日のタスク。止まっているものは理由を出す */
  today: Line[];
  /** 先に片づける：期限切れ・要確認・停滞のうち、今日やるに入っていないもの。理由のまとまり（group）の順 */
  attention: Line[];
  /** 待っているもの（先に片づけるに入ったものは除く） */
  waiting: Line[];
  projects: Entry[];
};

/** 期限を今日からの日数で短く（4日超過・今日まで・明日まで・あと3日・12/20） */
export function relDue(i: Item, today: string): { text: string; level?: "late" | "soon" } {
  const d = daysBetween(today, i.due!);
  const t = i.dueTentative ? "（仮）" : "";
  if (d < 0) return { text: `${-d}日超過${t}`, level: "late" };
  if (d === 0) return { text: `今日まで${t}`, level: "late" };
  if (d === 1) return { text: `明日まで${t}`, level: "soon" };
  if (d <= DAYS.due) return { text: `あと${d}日${t}`, level: d <= 3 ? "soon" : undefined };
  return { text: dueLabel(i) };
}

/** 先に片づけるのまとまり（この順に並べる） */
export const GROUPS = ["期限切れ", "今日が期限", "止まっている", "確認日が来た待ち", "動きのない待ち", "予定日を過ぎた", "状態が読めない", "日付が読めない"] as const;

/** 要確認のいちばんの理由のまとまりと、右端に出す短い値 */
function checkKind(i: Item, today: string): { group: string; right: string } {
  if (!i.statusRaw) return { group: "状態が読めない", right: "未記入" };
  if (!i.status) return { group: "状態が読めない", right: `「${i.statusRaw}」` };
  if (i.status === "waiting" && i.followUp && i.followUp <= today) return { group: "確認日が来た待ち", right: md(i.followUp) };
  if (i.status === "waiting" && !i.followUp) return { group: "動きのない待ち", right: `${daysBetween(i.lastActive, today)}日` };
  if (i.status === "planned" && i.planned && i.planned < today) return { group: "予定日を過ぎた", right: md(i.planned) };
  return { group: "日付が読めない", right: "" };
}

/**
 * 6区分を「今日やる／先に片づける／待っているもの／動いている案件」に整理する。1件は1か所にだけ出す。
 */
export function triage(items: Item[], today: string): Triage {
  const sec = Object.fromEntries(classify(items, today).map((s) => [s.key, s.entries])) as Record<SectionKey, Entry[]>;
  const stalled = new Map(sec.stalled.map((e) => [e.item.path, e]));

  const today_: Line[] = todayTasks(items, today).map((i) => {
    const st = stalled.get(i.path);
    const subs = [i.status === "done" ? "完了" : i.status === "planned" && i.planned === today ? "予定日が今日" : i.status && i.status !== "doing" ? STATUS_LABEL[i.status] : ""];
    if (i.loggedToday) subs.push("今日 記録あり");
    const sub = subs.filter(Boolean).join("　");
    const due = i.due && i.status !== "done" ? relDue(i, today) : null;
    const parts = [i.status === "doing" ? "進行中" : sub, due ? `期限 ${dueLabel(i)}` : ""];
    if (st) return { item: i, note: [st.note, ...parts].filter(Boolean).join("　"), warn: true, sub, right: `${st.days}日止まっている`, level: "late" as const };
    return { item: i, note: parts.filter(Boolean).join("　"), warn: due?.level === "late", sub, right: due?.text ?? "", level: due?.level };
  });
  const shown = new Set(today_.map((l) => l.item.path));

  type R = { item: Item; why: string[]; rank: number; group: string; right: string };
  const reasons = new Map<string, R>();
  const add = (e: Entry, why: string, rank: number, group: string, right: string) => {
    if (shown.has(e.item.path)) return;
    const r = reasons.get(e.item.path);
    if (!r) return void reasons.set(e.item.path, { item: e.item, why: [why], rank, group, right });
    r.why.push(why);
    if (rank < r.rank) Object.assign(r, { rank, group, right });
  };
  for (const e of sec.due)
    if ((e.days ?? 1) <= 0)
      add(
        e,
        e.days === 0 ? (e.item.dueTentative ? "今日が仮の期限" : "今日が期限") : e.item.dueTentative ? `仮の期限を${-e.days!}日過ぎた` : `期限を${-e.days!}日過ぎた`,
        0,
        e.days === 0 ? "今日が期限" : "期限切れ",
        dueLabel(e.item),
      );
  for (const e of sec.stalled) add(e, e.note, 1, "止まっている", `${e.days}日`);
  for (const e of sec.check) add(e, e.note, 2, ...(Object.values(checkKind(e.item, today)) as [string, string]));
  const g = (x: string) => (GROUPS as readonly string[]).indexOf(x);
  const attention = [...reasons.values()]
    .sort((a, b) => g(a.group) - g(b.group) || (a.item.due ?? "9999").localeCompare(b.item.due ?? "9999") || a.item.title.localeCompare(b.item.title))
    .map((r) => ({ item: r.item, note: r.why.join("、"), warn: true, group: r.group, right: r.right }));
  const flagged = new Set(reasons.keys());

  const waiting = sec.waiting
    .filter((e) => !flagged.has(e.item.path))
    .map((e) => ({
      item: e.item,
      note: `${e.item.waitingFor || "待ちの相手が未記入"}${e.item.followUp ? `　確認日 ${md(e.item.followUp)}` : `　${e.days}日 動きなし`}`,
      warn: false,
      sub: e.item.waitingFor || "相手が未記入",
      right: e.item.followUp ? `${md(e.item.followUp)} 確認` : `${e.days}日 動きなし`,
    }));

  return { today: today_, attention, waiting, projects: sec.projects };
}

/**
 * 次の一手の候補：今日やるのうち、完了していないタスクを次の順に並べる。
 * 期限を過ぎた（過ぎた日数が多い順）→ 期限が今日・明日 → 進行中で期限があるもの（近い順）→ 予定日が今日 → 期限のない進行中。
 * 同じ順位では最後に手を動かした日が新しいものを先にする。skip（記録中の作業）に当たるものは除く。
 */
export function nextUp(lines: Line[], today: string, skip: (i: Item) => boolean = () => false): Line[] {
  const rank = (i: Item) => {
    if (i.due && i.due < today) return 0;
    if (i.due && i.due <= addDays(today, 1)) return 1;
    if (i.status === "doing" && i.due) return 2;
    if (i.status === "planned" && i.planned === today) return 3;
    if (i.status === "doing") return 4;
    return 5;
  };
  return lines
    .filter((l) => (l.item.status === "doing" || l.item.status === "planned") && !skip(l.item))
    .sort(
      (a, b) =>
        rank(a.item) - rank(b.item) ||
        (rank(a.item) <= 2 ? (a.item.due ?? "").localeCompare(b.item.due ?? "") : 0) ||
        b.item.lastActive.localeCompare(a.item.lastActive) ||
        a.item.title.localeCompare(b.item.title),
    );
}
