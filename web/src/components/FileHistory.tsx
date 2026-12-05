import { useEffect, useState } from "preact/hooks";
import { baseName, gitApi, type DiffSpec, type FileHistory as History } from "../api";
import { drafts } from "../drafts";
import { events } from "../events";
import { when } from "./GitPanel";

type Props = { path: string; onDiff: (spec: DiffSpec) => void; active: string | null };

/** 行の数え方：前後の行を多重集合として比べた、増えた行と減った行（目安） */
function lineStat(before: string, after: string): [number, number] {
  const count = new Map<string, number>();
  for (const l of before.split("\n")) count.set(l, (count.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of after.split("\n")) {
    const n = count.get(l) ?? 0;
    if (n > 0) count.set(l, n - 1);
    else added++;
  }
  let removed = 0;
  count.forEach((n) => (removed += n));
  return [added, removed];
}

const Stat = ({ a, d }: { a: number; d: number }) => (
  <span class="fh-stat">
    <span class="add">+{a}</span> <span class="del">−{d}</span>
  </span>
);

/** エクスプローラーの下：開いているファイルの履歴（未保存・コミットしていない変更・Claude の編集・保存・コミット）を新しい順に。 */
export function FileHistory({ path, onDiff, active }: Props) {
  const [hist, setHist] = useState<History | null>(null);
  const [draft, setDraft] = useState(drafts.get(path));

  useEffect(() => {
    let timer: number | undefined;
    const load = () => gitApi.file(path).then(setHist, () => setHist(null));
    load();
    setDraft(drafts.get(path));
    const off = events.on((ev) => {
      if ((ev.type === "files" && ev.changes.some((c) => c.path === path)) || ev.type === "git") {
        clearTimeout(timer);
        timer = window.setTimeout(load, 400);
      }
    });
    const offD = drafts.on(() => setDraft(drafts.get(path)));
    return () => {
      off();
      offD();
      clearTimeout(timer);
    };
  }, [path]);

  const on = (spec: DiffSpec) => active === JSON.stringify(spec);
  const row = (spec: DiffSpec, title: string, sub: string, a: number, d: number, tip?: string) => (
    <button key={JSON.stringify(spec)} class={`fh-row${on(spec) ? " on" : ""}`} title={tip ?? title} onClick={() => onDiff(spec)}>
      <span class="fh-main">
        <span class="fh-title">{title}</span>
        <span class="fh-sub">{sub}</span>
      </span>
      <Stat a={a} d={d} />
    </button>
  );

  const items = [];
  if (draft) {
    const [a, d] = lineStat(draft.original, draft.text);
    items.push(row({ kind: "draft", path }, "未保存の変更", "最後の保存との差", a, d));
  }
  if (hist?.head) items.push(row({ kind: "head", path }, "コミットしていない変更", "最後のコミットとの差", hist.head.added, hist.head.removed));
  for (const e of hist?.entries ?? []) {
    if (e.type === "claude") items.push(row({ kind: "claude", path, id: e.id, prompt: e.prompt, at: e.at }, "Claude の編集", when(e.end ?? e.at), e.added, e.removed, e.prompt));
    else if (e.type === "save") items.push(row({ kind: "save", path, id: e.id, at: e.at }, "保存", when(e.at), e.added, e.removed));
    else items.push(row({ kind: "commit", path, sha: e.sha, message: e.message, at: e.at }, `コミット「${e.message}」`, when(e.at), e.added, e.removed, e.message));
  }

  return (
    <div class="fh">
      <div class="fh-head" title={path}>
        ファイル履歴：{baseName(path)}
      </div>
      <div class="fh-list">{items.length ? items : <div class="g-none">まだ履歴はありません</div>}</div>
    </div>
  );
}
