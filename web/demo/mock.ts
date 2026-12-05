/**
 * デモ用：サーバーの代わりに、ブラウザの中でサンプル Wiki を扱う。
 * fetch("/api/...") と EventSource("/api/events") を置き換える。
 */
import fixture from "./fixture.json";
import { api } from "../src/api";

const files = new Map<string, { text: string; mtime: number }>(
  Object.entries(fixture as Record<string, string>).map(([p, t]) => [p, { text: t, mtime: Date.now() / 1000 - 3600 }]),
);
const onedrive = new Map<string, { text: string; mtime: number }>();
let lastSync: number | null = null;
let mirrorTimer: number | undefined;
const MIRROR_DELAY = 5000;

export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

// --- 通知 ---
type Sink = { onmessage: ((m: { data: string }) => void) | null };
const sinks = new Set<Sink>();
function emit(ev: object) {
  const data = JSON.stringify(ev);
  sinks.forEach((s) => s.onmessage?.({ data }));
}

class FakeEventSource implements Sink {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  constructor(_url: string) {
    sinks.add(this);
    setTimeout(() => this.onopen?.(), 50);
  }
  close() {
    sinks.delete(this);
  }
}

// --- 一覧 ---
function listDir(dir: string) {
  const prefix = dir ? `${dir}/` : "";
  const dirs = new Set<string>();
  const out: { name: string; path: string; kind: "dir" | "file" }[] = [];
  for (const p of [...files.keys()].sort()) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const i = rest.indexOf("/");
    if (i >= 0) dirs.add(rest.slice(0, i));
    else out.push({ name: rest, path: p, kind: "file" });
  }
  const coll = { compare: (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0) };
  const d = [...dirs].sort(coll.compare).map((n) => ({ name: n, path: prefix + n, kind: "dir" as const }));
  out.sort((a, b) => coll.compare(a.name, b.name));
  return [...d, ...out];
}

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

function scheduleMirror() {
  clearTimeout(mirrorTimer);
  mirrorTimer = window.setTimeout(runMirror, MIRROR_DELAY);
}

function runMirror() {
  clearTimeout(mirrorTimer);
  mirrorTimer = undefined;
  const conflicts: string[] = [];
  for (const [p, d] of onedrive) {
    const s = files.get(p);
    if (lastSync && d.mtime > lastSync && (!s || s.text !== d.text)) conflicts.push(p);
  }
  const at = Date.now() / 1000;
  if (conflicts.length) {
    emit({ type: "mirror", at, copied: [], deleted: [], conflicts });
    return conflicts;
  }
  const copied: string[] = [];
  const deleted: string[] = [];
  for (const [p, s] of files) {
    if (onedrive.get(p)?.text !== s.text) {
      onedrive.set(p, { ...s });
      copied.push(p);
    }
  }
  for (const p of [...onedrive.keys()]) if (!files.has(p)) (onedrive.delete(p), deleted.push(p));
  lastSync = at;
  emit({ type: "mirror", at, copied, deleted, conflicts: [] });
  return [];
}

// --- Outlook（デモでは架空の予定を使う） ---
let outlook = { connected: false, expired: false, fetchedAt: null as number | null, error: null as string | null, events: [] as { start: string; end: string; title: string; teams: string | null }[], demo: true };

function importOutlook() {
  const events = [
    { start: "09:00", end: "09:30", title: "定例会議（デモ）", teams: "https://teams.microsoft.com/l/meetup-join/demo" },
    { start: "13:00", end: "14:00", title: "設計レビュー（デモ）", teams: "https://teams.microsoft.com/l/meetup-join/demo" },
    { start: "16:00", end: "16:30", title: "進捗確認（デモ）", teams: null },
  ];
  outlook = { ...outlook, connected: true, expired: false, fetchedAt: Date.now() / 1000, events };
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  const ymd = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const path = `1_daily/${t.getUTCFullYear()}-W${p2(week)}/${ymd}.md`;
  const base = files.get(path)?.text ?? (files.get("_templates/daily.md")?.text ?? "# {{date}}\n\n## 予定\n\n## 作業ログ\n").replaceAll("{{date}}", ymd);
  const lines = base.split("\n");
  const s0 = lines.findIndex((l) => l.trim() === "## 予定");
  let e0 = s0 + 1;
  while (e0 < lines.length && !lines[e0].startsWith("## ")) e0++;
  const timed = lines.slice(s0 + 1, e0).filter((l) => /^- \d/.test(l) && !l.endsWith("（Outlook）"));
  const others = lines.slice(s0 + 1, e0).filter((l) => l.trim() && !/^- \d/.test(l));
  const plan = [...timed, ...events.map((e) => `- ${e.start}〜${e.end} ${e.title} （Outlook）`)].sort((a, b) => a.slice(2, 7).padStart(5, "0").localeCompare(b.slice(2, 7).padStart(5, "0")));
  const text = [...lines.slice(0, s0), "## 予定", "", ...others, ...(others.length ? [""] : []), ...plan, "", ...lines.slice(e0)].join("\n");
  externalWrite(path, text);
  emit({ type: "outlook", ...outlook });
}

// --- 外から変える操作（デモの操作パネル用） ---
export function externalWrite(path: string, text: string) {
  const kind = files.has(path) ? "modified" : "added";
  files.set(path, { text, mtime: Date.now() / 1000 });
  emit({ type: "files", changes: [{ kind, path, hash: hash(text), self: false }] });
  scheduleMirror();
}

export function readText(path: string) {
  return files.get(path)?.text ?? "";
}

export function editOnOneDrive(path: string) {
  const cur = onedrive.get(path) ?? files.get(path);
  if (!cur) return;
  onedrive.set(path, { text: cur.text + "\nOneDrive 側で直接編集した行\n", mtime: Date.now() / 1000 + 1 });
}

export function resolveOneDrive() {
  onedrive.clear();
  lastSync = null;
}

function install() {
  api.rawUrl = (p) => {
    const t = files.get(p)?.text ?? "";
    return t.startsWith("data:image/") ? t : "";
  };
  const realFetch = window.fetch.bind(window);
  (window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.pathname.startsWith("/api/")) return realFetch(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    const q = url.searchParams;
    switch (`${method} ${url.pathname}`) {
      case "GET /api/health":
        return respond({ status: "ok", version: "0.1.0（デモ）", wiki: "サンプル Wiki", mirror: true });
      case "GET /api/tree":
        return respond({ dir: q.get("dir") ?? "", entries: listDir(q.get("dir") ?? "") });
      case "GET /api/file": {
        const p = q.get("path") ?? "";
        const f = files.get(p);
        return f ? respond({ path: p, text: f.text, hash: hash(f.text), mtime: f.mtime }) : respond({ error: "not_found" }, 404);
      }
      case "PUT /api/file": {
        const b = JSON.parse(String(init?.body));
        const cur = files.get(b.path);
        if ((cur ? hash(cur.text) : null) !== b.baseHash) return respond({ error: "conflict", currentHash: cur ? hash(cur.text) : null }, 409);
        files.set(b.path, { text: b.text, mtime: Date.now() / 1000 });
        emit({ type: "files", changes: [{ kind: cur ? "modified" : "added", path: b.path, hash: hash(b.text), self: true }] });
        scheduleMirror();
        return respond({ path: b.path, hash: hash(b.text), mtime: Date.now() / 1000 });
      }
      case "GET /api/home": {
        const since = q.get("since") ?? "";
        const pick = (p: string) =>
          p.startsWith("3_tasks/") ||
          /^2_projects\/[^/]+(\.md|\/README\.md)$/i.test(p) ||
          (p.startsWith("1_daily/") && (/(\d{4}-\d{2}-\d{2})\.md$/.exec(p)?.[1] ?? "") >= since);
        return respond({ files: [...files].filter(([p]) => p.endsWith(".md") && pick(p)).map(([path, f]) => ({ path, text: f.text, mtime: f.mtime })) });
      }
      case "GET /api/outlook":
        return respond(outlook);
      case "PUT /api/outlook/token":
      case "POST /api/outlook/refresh":
        importOutlook();
        return respond(outlook);
      case "DELETE /api/outlook/token":
        outlook = { ...outlook, connected: false };
        emit({ type: "outlook", ...outlook });
        return respond(outlook);
      case "GET /api/credits":
      case "POST /api/credits/refresh":
        return respond({
          items: [
            { id: "claude", name: "Claude", ok: true, usage: { percent: 42, used: 42, limit: 100, unit: "%", resets: "2026-12-31" }, at: Date.now() / 1000, reason: null, configured: true },
            { id: "copilot", name: "Copilot", ok: false, usage: null, at: null, reason: "デモのため取得不可にしています", configured: true },
          ],
        });
      case "GET /api/mirror":
        return respond({ target: "OneDrive/Desktop/workspace/wiki（デモ）", lastSync, pending: mirrorTimer !== undefined, conflicts: [] });
      case "POST /api/mirror/run": {
        const c = runMirror();
        return respond({ conflicts: c }, c.length ? 409 : 200);
      }
    }
    return respond({ error: "not_found" }, 404);
  };
}

install();
