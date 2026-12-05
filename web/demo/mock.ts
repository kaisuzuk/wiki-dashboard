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
