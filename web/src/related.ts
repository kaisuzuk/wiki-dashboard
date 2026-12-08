import { api } from "./api";
import { addDays, readItems, STATUS_LABEL, todayTasks, type Item } from "./home";
import { ymd } from "./worklog";

/** 関連の候補：タスクと案件のノート */
export type Candidate = { path: string; title: string; kind: "task" | "project"; note: string; lastLogged: string | null };
export type Group = { label: string; items: (Candidate & { marks: number[] })[] };

/** 「最近記録した」に入れる日数 */
const RECENT_DAYS = 14;
const MAX = 8;

const toCandidate = (i: Item): Candidate => ({
  path: i.path,
  title: i.title,
  kind: i.kind,
  note: i.status ? STATUS_LABEL[i.status] : "",
  lastLogged: i.lastLogged,
});

/** 候補を作る：完了・中止を除いたタスクと案件。today に今日やる（todayTasks）を先に */
export function candidates(items: Item[], today: string): { all: Candidate[]; today: Candidate[] } {
  const live = items.filter((i) => i.status !== "done" && i.status !== "dropped");
  return { all: live.map(toCandidate), today: todayTasks(items, today).filter((i) => live.includes(i)).map(toCandidate) };
}

let cache: { at: number; value: Promise<{ all: Candidate[]; today: Candidate[] }> } | null = null;

/** Wiki から候補を読む（30秒は同じものを使う） */
export function loadCandidates(): Promise<{ all: Candidate[]; today: Candidate[] }> {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  const today = ymd(new Date());
  const value = api.home(addDays(today, -RECENT_DAYS)).then((r) => candidates(readItems(r.files, today), today));
  value.catch(() => (cache = null));
  cache = { at: Date.now(), value };
  return value;
}

const norm = (s: string) => s.normalize("NFC").toLowerCase();

/** 題名の中の語の位置（空白で区切った語がすべて含まれるとき）。なければ null */
export function match(title: string, query: string): number[] | null {
  const t = norm(title);
  const marks: number[] = [];
  for (const term of norm(query).split(/\s+/).filter(Boolean)) {
    const at = t.indexOf(term);
    if (at < 0) return null;
    for (let k = 0; k < term.length; k++) marks.push(at + k);
  }
  return marks;
}

/** 欄に打った語から候補のまとまりを作る。空のときは今日やると最近記録したもの */
export function groups(c: { all: Candidate[]; today: Candidate[] }, query: string, today: string): Group[] {
  const plain = (xs: Candidate[]) => xs.map((x) => ({ ...x, marks: [] as number[] }));
  if (!query.trim()) {
    const first = c.today.slice(0, MAX);
    const seen = new Set(first.map((x) => x.path));
    const since = addDays(today, -RECENT_DAYS);
    const recent = c.all
      .filter((x) => !seen.has(x.path) && x.lastLogged && x.lastLogged >= since)
      .sort((a, b) => b.lastLogged!.localeCompare(a.lastLogged!))
      .slice(0, Math.max(0, MAX - first.length))
      .map((x) => ({ ...x, note: x.lastLogged!.slice(5).replace("-", "/") }));
    return [
      { label: "今日やる", items: plain(first) },
      { label: "最近記録した", items: plain(recent) },
    ].filter((g) => g.items.length);
  }
  const hits = c.all
    .map((x) => ({ ...x, marks: match(x.title, query) }))
    .filter((x): x is Candidate & { marks: number[] } => !!x.marks)
    // 先頭から一致するもの、最近記録したもの、短いものの順
    .sort((a, b) => Number(b.marks[0] === 0) - Number(a.marks[0] === 0) || (b.lastLogged ?? "").localeCompare(a.lastLogged ?? "") || a.title.length - b.title.length)
    .slice(0, MAX);
  return hits.length ? [{ label: "", items: hits }] : [];
}
