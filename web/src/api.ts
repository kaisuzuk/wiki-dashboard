export type Entry = { name: string; path: string; kind: "dir" | "file" };
export type FileData = { path: string; text: string; hash: string; mtime: number };
export type FileChange = { kind: "added" | "modified" | "deleted"; path: string; hash: string | null; self: boolean };
export type MirrorEvent = { type: "mirror"; at: number; copied: string[]; deleted: string[]; conflicts: string[] };
export type OutlookEvent = { start: string; end: string; title: string; teams: string | null };
export type OutlookStatus = { connected: boolean; expired: boolean; fetchedAt: number | null; error: string | null; events: OutlookEvent[]; demo?: boolean };
export type ServerEvent =
  | { type: "files"; changes: FileChange[] }
  | MirrorEvent
  | ({ type: "outlook" } & OutlookStatus)
  | { type: "git"; what: string }
  | { type: "sessions"; created?: string }
  | { type: "repo"; session: string }
  | { type: "ai"; term: string; state: AiState; prev: AiState | null; notice: string }
  | { type: "child-finish"; id: string; title: string; outcome: "done" | "paused" }
  | { type: "child-done"; id: string; title: string; outcome: "done" | "paused"; report: boolean; delivered: boolean }
  | ({ type: "credits" } & CreditsStatus);
export type CreditUsage = { percent: number | null; used: number | null; limit: number | null; unit: string | null; resets: string | null };
export type CreditItem = { id: string; name: string; ok: boolean; usage: CreditUsage | null; at: number | null; reason: string | null; configured: boolean };
export type CreditsStatus = { items: CreditItem[] };
export type MirrorStatus = { target: string | null; lastSync?: number | null; pending?: boolean; conflicts?: string[] };

const WRITE_HEADERS = { "content-type": "application/json", "x-wikidash": "1" };

export class ConflictError extends Error {
  constructor(public currentHash: string | null) {
    super("conflict");
  }
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.url}`);
  return res.json() as Promise<T>;
}

export const api = {
  health: () => fetch("/api/health").then(json<{ status: string; version: string; wiki: string; mirror: boolean }>),
  tree: (dir = "") =>
    fetch(`/api/tree?dir=${encodeURIComponent(dir)}`).then(json<{ dir: string; entries: Entry[] }>),
  read: (path: string) => fetch(`/api/file?path=${encodeURIComponent(path)}`).then(json<FileData>),
  /** ファイルがなければ null */
  async readOrNull(path: string): Promise<FileData | null> {
    const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
    return res.status === 404 ? null : json<FileData>(res);
  },
  /** keepalive：ページを閉じる直前の保存でも送り切る（本文が 64KB を超えるときは使えない） */
  async write(path: string, text: string, baseHash: string | null, keepalive = false) {
    const body = JSON.stringify({ path, text, baseHash });
    const res = await fetch("/api/file", {
      method: "PUT",
      headers: WRITE_HEADERS,
      body,
      keepalive: keepalive && body.length < 60000,
    });
    if (res.status === 409) throw new ConflictError((await res.json()).currentHash);
    return json<{ path: string; hash: string; mtime: number }>(res);
  },
  /** 画像の URL。デモではブラウザ内のデータに差し替える */
  rawUrl: (path: string) => `/api/raw?path=${encodeURIComponent(path)}`,
  /** ホームの集計に使うタスク・案件と、since 以降の Daily */
  home: (since: string) =>
    fetch(`/api/home?since=${encodeURIComponent(since)}`).then(json<{ files: { path: string; text: string; mtime: number }[] }>),
  outlook: () => fetch("/api/outlook").then(json<OutlookStatus>),
  outlookToken: (token: string) =>
    fetch("/api/outlook/token", { method: "PUT", headers: WRITE_HEADERS, body: JSON.stringify({ token }) }).then(json<OutlookStatus>),
  outlookClear: () => fetch("/api/outlook/token", { method: "DELETE", headers: WRITE_HEADERS }).then(json<OutlookStatus>),
  outlookRefresh: () => fetch("/api/outlook/refresh", { method: "POST", headers: WRITE_HEADERS }).then(json<OutlookStatus>),
  credits: () => fetch("/api/credits").then(json<CreditsStatus>),
  creditsRefresh: () => fetch("/api/credits/refresh", { method: "POST", headers: WRITE_HEADERS }).then(json<CreditsStatus>),
  mirror: () => fetch("/api/mirror").then(json<MirrorStatus>),
  runMirror: () => fetch("/api/mirror/run", { method: "POST", headers: WRITE_HEADERS }),
};

export function parentDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export type TermState = {
  id: string;
  name: string;
  command: string;
  available: boolean;
  running: boolean;
  started: boolean;
  exitCode: number | null;
  error: string | null;
};

export const termApi = {
  list: () => fetch("/api/terminals").then(json<{ terminals: TermState[] }>).then((r) => r.terminals),
  url: (id: string, cols: number, rows: number) =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminals/${encodeURIComponent(id)}?cols=${cols}&rows=${rows}`,
};

export type ChangeKind = "added" | "modified" | "deleted";
export type GitChange = { path: string; kind: ChangeKind };
export type Commit = { sha: string; at: number; message: string; files: GitChange[] };
export type GitStatus = { enabled: boolean; dir: string; hooks: boolean; changes: GitChange[]; last: Commit | null; review?: ReviewItem[] };
/** AI が変えて、まだ確認していないファイル */
export type ReviewItem = { path: string; kind: ChangeKind; at: number; updated: number; prompts: string[]; added: number; removed: number };
export type SaveRecord = { id: string; at: number; path: string; before: string | null; after: string };
export type ClaudeTurn = { id: string; at: number; end: number; session: string; prompt: string; files: GitChange[]; agent?: "claude" | "copilot" };
export type HistoryEntry =
  | { type: "save"; id: string; at: number; added: number; removed: number }
  | { type: "claude"; id: string; at: number; end?: number; prompt: string; added: number; removed: number }
  | { type: "commit"; sha: string; at: number; message: string; added: number; removed: number };
export type FileHistory = { head: { added: number; removed: number } | null; entries: HistoryEntry[] };
/** 比較タブで開くもの */
export type DiffSpec =
  | { kind: "head"; path: string }
  | { kind: "commit"; path: string; sha: string; message?: string; at?: number }
  | { kind: "save"; path: string; id: string; at?: number }
  | { kind: "claude"; path: string; id: string; prompt?: string; at?: number }
  | { kind: "draft"; path: string }
  | { kind: "review"; path: string }
  | { kind: "repo"; path: string; session: string; from?: "turn" | "commit"; id?: string; at?: number; prompt?: string; message?: string };
export type DiffSource = { path: string; before: string | null; after: string | null };

export const gitApi = {
  status: () => fetch("/api/git").then(json<GitStatus>),
  init: () => fetch("/api/git/init", { method: "POST", headers: WRITE_HEADERS }).then(json<GitStatus>),
  async commit(paths: string[], message: string) {
    const res = await fetch("/api/git/commit", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ paths, message }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.message ?? body.error ?? String(res.status));
    return body as { sha: string; indexes: string[]; files: string[] };
  },
  file: (path: string) => fetch(`/api/git/file?path=${encodeURIComponent(path)}`).then(json<FileHistory>),
  log: (path?: string) => fetch(`/api/git/log${path ? `?path=${encodeURIComponent(path)}` : ""}`).then(json<{ commits: Commit[] }>).then((r) => r.commits),
  saves: () => fetch("/api/git/saves").then(json<{ saves: SaveRecord[] }>).then((r) => r.saves),
  claude: () => fetch("/api/git/claude").then(json<{ turns: ClaudeTurn[]; active: number }>),
  source: (spec: Exclude<DiffSpec, { kind: "draft" }>) => {
    if (spec.kind === "repo") return sessionApi.diff(spec);
    const q = new URLSearchParams({ kind: spec.kind, path: spec.path });
    if (spec.kind === "commit") q.set("sha", spec.sha);
    if (spec.kind === "save" || spec.kind === "claude") q.set("id", spec.id);
    return fetch(`/api/git/source?${q}`).then(json<DiffSource>);
  },
  approve: (paths: string[]) =>
    fetch("/api/review/approve", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ paths }) }).then(json<{ approved: string[] }>),
  /** AI が書き換える前の内容に戻す。source = review（確認待ち）か claude（その応答の前） */
  revert: (path: string, source: "review" | "claude" = "review", id?: string) =>
    fetch("/api/review/revert", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ path, source, id }) }).then(
      json<{ path: string; deleted: boolean }>,
    ),
};

/** 子セッション：リポジトリで AI と1つの作業をする場所 */
export type Child = {
  id: string; repo: string; agent: string; title: string; related: string | null; created: number; term: string;
  prompt: string; state: "active" | "reporting"; outcome: "done" | "paused" | null;
};
export type RepoInfo = { id: string; name: string; path: string; exists: boolean };
export type SessionsInfo = { repos: RepoInfo[]; agents: { id: string; name: string }[]; children: Child[] };
export type RepoChange = { path: string; kind: ChangeKind; added: number; removed: number };
export type RepoTurn = { id: string; at: number; end: number; agent: "claude" | "copilot"; prompt: string; files: RepoChange[] };
export type RepoCommit = { sha: string; at: number; message: string; files: RepoChange[] };
export type RepoHistory = {
  start: { added: number; removed: number } | null;
  since?: "start" | "head";
  entries: (
    | { type: "turn"; id: string; at: number; end?: number; prompt: string; agent: string; added: number; removed: number }
    | { type: "commit"; sha: string; at: number; message: string; added: number; removed: number }
  )[];
};
export type RepoChanges = { git: boolean; since: "start" | "head" | null; changes: RepoChange[] };
export type RepoFile = { path: string; text: string; binary: boolean; size: number; truncated: boolean };

export const sessionApi = {
  list: () => fetch("/api/sessions").then(json<SessionsInfo>),
  create: (body: { repo: string; agent: string; title: string; related: string | null; prompt: string }) =>
    fetch("/api/sessions", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify(body) }).then(json<SessionsInfo & { created: string }>),
  /** 作業を閉じる：AI に報告を書かせ、書けたら親（Wiki）の AI に渡す */
  finish: (id: string, outcome: "done" | "paused") =>
    fetch(`/api/sessions/${encodeURIComponent(id)}/finish`, { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ outcome }), signal: AbortSignal.timeout(15000) }).then(
      json<SessionsInfo>,
    ),
  remove: (id: string) =>
    fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE", headers: WRITE_HEADERS, signal: AbortSignal.timeout(15000) }).then(json<SessionsInfo>),
  tree: (repo: string, dir = "") =>
    fetch(`/api/repo/tree?repo=${encodeURIComponent(repo)}&dir=${encodeURIComponent(dir)}`).then(json<{ entries: Entry[] }>),
  /** この作業で変わったファイル（作業を始めたときから今まで。since が head なら最後のコミットから） */
  changes: (session: string) => fetch(`/api/repo/changes?session=${encodeURIComponent(session)}`).then(json<RepoChanges>),
  diff: (spec: Extract<DiffSpec, { kind: "repo" }>) => {
    const q = new URLSearchParams({ session: spec.session, path: spec.path, kind: spec.from ?? "start" });
    if (spec.id) q.set("id", spec.id);
    return fetch(`/api/repo/diff?${q}`).then(json<DiffSource>);
  },
  turns: (session: string) => fetch(`/api/repo/turns?session=${encodeURIComponent(session)}`).then(json<{ turns: RepoTurn[]; active: number }>),
  log: (session: string, path?: string) =>
    fetch(`/api/repo/log?session=${encodeURIComponent(session)}${path ? `&path=${encodeURIComponent(path)}` : ""}`).then(json<{ commits: RepoCommit[] }>).then((r) => r.commits),
  history: (session: string, path: string) =>
    fetch(`/api/repo/history?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`).then(json<RepoHistory>),
  file: (repo: string, path: string) => fetch(`/api/repo/file?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`).then(json<RepoFile>),
};

export const DIFF_PREFIX = "diff:";
export const diffTab = (spec: DiffSpec) => DIFF_PREFIX + JSON.stringify(spec);
export function parseDiffTab(tab: string): DiffSpec | null {
  if (!tab.startsWith(DIFF_PREFIX)) return null;
  try {
    return JSON.parse(tab.slice(DIFF_PREFIX.length)) as DiffSpec;
  } catch {
    return null;
  }
}

/** AI の作業状況（F-15〜F-17） */
export type AiState = "running" | "waiting" | "idle" | "stopped";
export type AiTodo = { id: string; content: string; active: string; status: "pending" | "in_progress" | "completed" };
export type AiItem = {
  term: string; session: string; title: string; agent: string; related: string | null; running: boolean; state: AiState;
  since: number | null; prompt: string; tool: string; notice: string; todos: AiTodo[]; finished: number | null;
};
export const aiApi = {
  status: () => fetch("/api/ai").then(json<{ items: AiItem[] }>).then((r) => r.items),
  ask: (term: string, text: string) =>
    fetch(`/api/ai/${encodeURIComponent(term)}/ask`, { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ text }) }).then(json<{ ok: boolean }>),
};
