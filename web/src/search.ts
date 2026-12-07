/**
 * 検索：ファイル名で開く（Ctrl/⌘+P）・全文検索（Ctrl/⌘+Shift+F）のサーバーとのやり取り、あいまい一致、
 * 最近開いたノート、検索結果の行へ移る知らせ。
 * session は Wiki なら "wiki"、子セッションならその id（検索の範囲はそのセッションのフォルダー）。
 */

export type SearchHit = { line: number; text: string; ranges: [number, number][]; offset: number };
export type SearchFile = { path: string; count: number; matches: SearchHit[] };
export type SearchResult = { results: SearchFile[]; matches: number; files: number; truncated: boolean };
export type SearchQuery = { q: string; case: boolean; regex: boolean; dir: string };

const sessionParam = (session: string) => (session && session !== "wiki" ? `&session=${encodeURIComponent(session)}` : "");

export const searchApi = {
  async files(session: string): Promise<string[]> {
    const res = await fetch(`/api/files?x=1${sessionParam(session)}`);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()).files;
  },
  async search(session: string, q: SearchQuery, signal?: AbortSignal): Promise<SearchResult> {
    const p = new URLSearchParams({ q: q.q, case: q.case ? "1" : "0", regex: q.regex ? "1" : "0", dir: q.dir });
    const res = await fetch(`/api/search?${p}${sessionParam(session)}`, { signal });
    if (res.status === 400) {
      const code = (await res.json()).error;
      throw new SearchFailed(code === "timeout" ? "時間がかかりすぎるため止めました" : "正規表現が正しくありません");
    }
    if (!res.ok) throw new SearchFailed("検索できませんでした");
    return res.json();
  },
};

export class SearchFailed extends Error {}

// --- あいまい一致（Ctrl/⌘+P） ---

export type FuzzyHit = { path: string; score: number; nameMarks: number[]; dirMarks: number[] };

/** text の中に term の文字が順に（とびとびでも）あれば、その位置。なければ null */
function subsequence(text: string, term: string, from = 0): number[] | null {
  const marks: number[] = [];
  let i = from;
  for (const ch of term) {
    const at = text.indexOf(ch, i);
    if (at < 0) return null;
    marks.push(at);
    i = at + 1;
  }
  return marks;
}

/** 続いている文字が多く、前のほうで当たるほど高い */
function rate(marks: number[], text: string) {
  let s = 0;
  for (let k = 0; k < marks.length; k++) {
    if (k > 0 && marks[k] === marks[k - 1] + 1) s += 3;
    if (marks[k] === 0 || "/_- .".includes(text[marks[k] - 1] ?? "")) s += 2;
  }
  return s - marks[0] * 0.05;
}

/**
 * 空白で区切った語がすべて当たるファイル。語ごとに、ファイル名で当たればファイル名に、
 * 当たらなければフォルダーを含むパスで当てる（ファイル名で当たるほうを上にする）。
 */
export function fuzzy(paths: string[], query: string, limit = 50): FuzzyHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const out: FuzzyHit[] = [];
  for (const path of paths) {
    const lower = path.toLowerCase();
    const cut = lower.lastIndexOf("/") + 1;
    const name = lower.slice(cut);
    const dir = lower.slice(0, cut);
    let score = 0;
    const nameMarks: number[] = [];
    const dirMarks: number[] = [];
    let ok = true;
    for (const t of terms) {
      const inName = subsequence(name, t);
      if (inName) {
        score += 10 + rate(inName, name);
        nameMarks.push(...inName);
        continue;
      }
      const inPath = subsequence(lower, t);
      if (!inPath) {
        ok = false;
        break;
      }
      score += rate(inPath, lower);
      for (const m of inPath) (m >= cut ? nameMarks.push(m - cut) : dirMarks.push(m));
    }
    if (!ok) continue;
    score -= dir.split("/").length * 0.1 + name.length * 0.01;
    out.push({ path, score, nameMarks: [...new Set(nameMarks)], dirMarks: [...new Set(dirMarks)] });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

// --- 最近開いたノート（セッションごと） ---

const RECENT_KEY = "wikidash.recent";
const RECENT_MAX = 30;

function loadRecent(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export const recent = {
  get: (session: string): string[] => loadRecent()[session] ?? [],
  add(session: string, path: string) {
    const all = loadRecent();
    const list = [path, ...(all[session] ?? []).filter((p) => p !== path)].slice(0, RECENT_MAX);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify({ ...all, [session]: list }));
    } catch {
      /* 覚えられない環境では覚えない */
    }
  },
};

// --- 検索結果の行へ移る ---

/** line は 1 始まり。heading があれば、その見出しの行へ移る（開いた側が本文から探す） */
export type Reveal = { path: string; line: number; text: string; at: number; heading?: string };
let pending: Reveal | null = null;
const revealers = new Set<() => void>();

/** そのファイルを開いたら、その行へスクロールして一時的に色を付ける（開いているなら今すぐ） */
export function reveal(path: string, line: number, text: string) {
  pending = { path, line, text, at: Date.now() };
  revealers.forEach((l) => l());
}

/** そのノートを開いたら、リンクの `#…` に当たる見出しへ移る */
export function revealHeading(path: string, heading: string) {
  pending = { path, line: 0, text: "", at: Date.now(), heading };
  revealers.forEach((l) => l());
}

/** 自分のファイルへの知らせがあれば受け取る（1回だけ） */
export function takeReveal(path: string): Reveal | null {
  if (!pending || pending.path !== path || Date.now() - pending.at > 5000) return null;
  const r = pending;
  pending = null;
  return r;
}

export function onReveal(l: () => void) {
  revealers.add(l);
  return () => revealers.delete(l);
}
