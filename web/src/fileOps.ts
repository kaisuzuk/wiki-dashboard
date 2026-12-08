/**
 * エクスプローラーのファイル操作の決まり：名前の確かめ方、拡張子の補い、元に戻すための記録。
 */
import { api, parentDir } from "./api";

const BAD = /[\\:*?"<>|]/;

/** 名前（"a/b.md" のように下のフォルダーを含めてもよい）の誤り。なければ null。siblings は同じフォルダーにある名前 */
export function nameError(name: string, siblings: string[], self?: string): string | null {
  const v = name.trim();
  if (!v) return "名前を入れてください";
  const parts = v.split("/").filter(Boolean);
  if (BAD.test(v)) return "\\ : * ? \" < > | は使えません";
  if (parts.some((p) => p.startsWith("."))) return "「.」で始まる名前は使えません";
  if (parts.some((p) => p.endsWith(".") || p !== p.trim())) return "名前の最後に「.」や空白は使えません";
  const first = parts[0]?.toLowerCase();
  if (first && first !== self?.toLowerCase() && siblings.some((s) => s.toLowerCase() === first) && parts.length === 1)
    return `「${parts[0]}」はすでにあります`;
  return null;
}

/** 新しいファイルの名前に拡張子がなければ .md を付ける */
export function withExt(name: string): string {
  const v = name.trim().replace(/\/+$/, "");
  const last = v.slice(v.lastIndexOf("/") + 1);
  return last.includes(".") ? v : `${v}.md`;
}

/** 名前の欄で最初に選ぶ範囲（拡張子の前まで） */
export function baseRange(name: string): [number, number] {
  const i = name.lastIndexOf(".");
  return [0, i > 0 ? i : name.length];
}

export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** path が base か、その中にあるか */
export const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/** base の名前を from から to に変えたあとの path */
export const moved = (path: string, from: string, to: string) => (under(path, from) ? to + path.slice(from.length) : path);

export type FileOp =
  | { t: "create"; path: string; kind: "file" | "dir" }
  | { t: "rename"; from: string; to: string }
  | { t: "delete"; id: string; path: string; kind: "file" | "dir" };

const KEY = "wikidash.fileUndo";
const MAX = 20;

function load(): FileOp[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 元に戻せる操作（新しいものが最後）。再読み込みしても残す */
export const undoStack = {
  push(op: FileOp) {
    const list = [...load(), op].slice(-MAX);
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      /* 覚えられない環境では戻せない */
    }
  },
  pop(): FileOp | undefined {
    const list = load();
    const op = list.pop();
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      /* 同上 */
    }
    return op;
  },
  peek: (): FileOp | undefined => load().at(-1),
};

export type Effects = { renamed: (from: string, to: string) => void; deleted: (path: string) => void };

/** 操作を取り消す。取り消したあとの場所（なければ null）を返す */
export async function revert(op: FileOp, fx: Effects): Promise<string | null> {
  if (op.t === "create") {
    await api.deleteFile(op.path);
    fx.deleted(op.path);
    return null;
  }
  if (op.t === "rename") {
    fx.renamed(op.to, op.from);
    try {
      await api.renameFile(op.to, op.from);
    } catch (e) {
      fx.renamed(op.from, op.to);
      throw e;
    }
    return op.from;
  }
  const res = await api.restoreFile(op.id);
  return res.path;
}

export const label = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export { parentDir };
