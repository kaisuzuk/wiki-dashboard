import { useEffect, useMemo, useState } from "preact/hooks";
import { api, baseName, gitApi, type DiffSource, type DiffSpec } from "../api";
import { drafts } from "../drafts";
import { events } from "../events";
import { rebaseBlock, replaceLines, resolveLink } from "../markdown/blocks";
import { collapse, diffText, type Op } from "../markdown/diff";

type Props = { spec: DiffSpec; onOpen: (path: string) => void };

const time = (at?: number) =>
  at ? new Date(at * (at < 1e12 ? 1000 : 1)).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/** 比べるものの説明（前 → 後） */
function describe(spec: DiffSpec): { title: string; before: string; after: string } {
  switch (spec.kind) {
    case "head":
      return { title: "コミットしていない変更", before: "最後のコミット", after: "今のファイル" };
    case "draft":
      return { title: "未保存の編集", before: "保存されている内容", after: "編集中の内容" };
    case "save":
      return { title: `保存 ${time(spec.at)}`, before: "保存する前", after: "保存した内容" };
    case "claude":
      return { title: `Claude の編集 ${time(spec.at)}`, before: "応答の前", after: "応答の後" };
    case "commit":
      return { title: `コミット ${time(spec.at)}${spec.message ? `「${spec.message}」` : ""}`, before: "1つ前のコミット", after: "このコミット" };
  }
}

async function loadSource(spec: DiffSpec): Promise<DiffSource> {
  if (spec.kind !== "draft") return gitApi.source(spec);
  const file = await api.readOrNull(spec.path);
  const d = drafts.get(spec.path);
  const before = file?.text ?? "";
  if (!d) return { path: spec.path, before, after: before };
  const after = rebaseBlock(before, d.original, d.text) ?? replaceLines(before, d.start, d.end, d.text);
  return { path: spec.path, before, after };
}

/** 整形表示のままの差分（F-14）。追加は＋の青、削除は−のオレンジ。変わらない部分はたたむ。 */
export function DiffView({ spec, onOpen }: Props) {
  const [src, setSrc] = useState<DiffSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const info = describe(spec);
  const live = spec.kind === "head" || spec.kind === "draft"; // 今の内容と比べるものは、変わったら読み直す

  const reload = () =>
    loadSource(spec).then(
      (s) => (setSrc(s), setError(null)),
      () => setError("比べる内容を読み込めませんでした"),
    );

  useEffect(() => {
    reload();
  }, [JSON.stringify(spec)]);

  useEffect(() => {
    if (!live) return;
    const offFiles = events.on((ev) => {
      if ((ev.type === "files" && ev.changes.some((c) => c.path === spec.path)) || (ev.type === "git" && ev.what === "commit")) reload();
    });
    const offDrafts = spec.kind === "draft" ? drafts.on(reload) : () => undefined;
    return () => {
      offFiles();
      offDrafts();
    };
  }, [JSON.stringify(spec)]);

  const ops = useMemo(
    () =>
      src
        ? diffText(src.before, src.after, (s) => {
            const p = resolveLink(spec.path, s);
            return p === null ? s : api.rawUrl(p);
          })
        : [],
    [src],
  );
  const added = ops.filter((o) => o.op === "add").length;
  const removed = ops.filter((o) => o.op === "del").length;
  const shown = useMemo(() => (all ? ops.map((op) => ({ kind: "op" as const, op })) : collapse(ops)), [ops, all]);

  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    const p = resolveLink(spec.path, a.getAttribute("href") ?? "");
    e.preventDefault();
    if (p !== null) onOpen(p);
  };

  const row = (o: Op, key: string | number) => (
    <div key={key} class={`dl dl-${o.op}`} style={o.unit.indent ? { paddingLeft: `${30 + o.unit.indent * 9}px` } : undefined}>
      <span class="dl-sign">{o.op === "add" ? "＋" : o.op === "del" ? "−" : ""}</span>
      <div class={`dl-body md${o.unit.kind.startsWith("trow:") || o.unit.kind === "thead" ? " dl-table" : ""}`} dangerouslySetInnerHTML={{ __html: o.unit.html }} />
    </div>
  );

  return (
    <div class="diff">
      <div class="diff-head">
        <div class="diff-title">
          <span class="diff-kind">{info.title}</span>
          <button class="diff-path" title="ファイルを開く" onClick={() => onOpen(spec.path)}>
            {spec.path}
          </button>
        </div>
        {spec.kind === "claude" && spec.prompt && <div class="diff-prompt" title={spec.prompt}>指示：{spec.prompt}</div>}
        <div class="diff-bar">
          <span class="diff-legend del">− {info.before}</span>
          <span class="diff-arrow">→</span>
          <span class="diff-legend add">＋ {info.after}</span>
          <span class="fill" />
          {src && (
            <span class="diff-count">
              <span class="add">＋{added}</span> <span class="del">−{removed}</span>
            </span>
          )}
          <label class="diff-all">
            <input type="checkbox" checked={all} onChange={(e) => setAll((e.target as HTMLInputElement).checked)} />
            全体を表示
          </label>
        </div>
      </div>
      {error && <div class="note-error">{error}</div>}
      {src && src.before === null && src.after !== null && <div class="diff-note">新しいファイル</div>}
      {src && src.after === null && <div class="diff-note">このファイルは削除されています</div>}
      {src && added + removed === 0 && <div class="diff-note">違いはありません</div>}
      <div class="diff-body" onClick={onClick}>
        {shown.map((s, i) =>
          s.kind === "op" ? (
            row(s.op, i)
          ) : opened.has(i) ? (
            s.ops.map((o, k) => row(o, `${i}-${k}`))
          ) : (
            <button key={i} class="dl-gap" onClick={() => setOpened((o) => new Set(o).add(i))}>
              変わらない {s.ops.length} ブロックを表示
            </button>
          ),
        )}
      </div>
    </div>
  );
}

export function diffLabel(spec: DiffSpec): string {
  const mark = { head: "変更", draft: "未保存", save: "保存", claude: "Claude", commit: "履歴" }[spec.kind];
  return `${mark}：${baseName(spec.path)}`;
}
