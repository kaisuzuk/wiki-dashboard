import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { highlightBlocks, highlightLines, type Tok } from "../highlight";
import { api, baseName, gitApi, type DiffSource, type DiffSpec } from "../api";
import { drafts } from "../drafts";
import { events } from "../events";
import { rebaseBlock, replaceLines, resolveLink } from "../markdown/blocks";
import { followLink } from "../links";
import { diffLines, diffText, fold, toRows, type Op, type Row } from "../markdown/diff";

type Props = { spec: DiffSpec; onOpen: (path: string) => void; onReviewed?: (path: string) => void };
type Prefs = { layout: "split" | "unified"; mode: "preview" | "source"; all: boolean };
const PREFS = "wikidash.diff";
function loadPrefs(): Prefs {
  try {
    return { layout: "split", mode: "preview", all: false, ...JSON.parse(localStorage.getItem(PREFS) ?? "{}") };
  } catch {
    return { layout: "split", mode: "preview", all: false };
  }
}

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
      return { title: `AI の編集 ${time(spec.at)}`, before: "応答の前", after: "応答の後" };
    case "commit":
      return { title: `コミット ${time(spec.at)}${spec.message ? `「${spec.message}」` : ""}`, before: "1つ前のコミット", after: "このコミット" };
    case "review":
      return { title: "AI の変更", before: "AI が書き換える前", after: "今のファイル" };
  }
}

async function loadSource(spec: DiffSpec): Promise<DiffSource> {
  if (spec.kind !== "draft") return gitApi.source(spec);
  const file = await api.readOrNull(spec.path);
  const d = drafts.get(spec.path);
  const before = file?.text ?? "";
  if (!d) return { path: spec.path, before, after: before };
  const after = d.whole ? d.text : (rebaseBlock(before, d.original, d.text) ?? replaceLines(before, d.start, d.end, d.text));
  return { path: spec.path, before, after };
}

/** 整形表示のままの差分（F-14）。追加は＋の青、削除は−のオレンジ。変わらない部分はたたむ。 */
export function DiffView({ spec, onOpen, onReviewed }: Props) {
  const [src, setSrc] = useState<DiffSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = (p: Partial<Prefs>) =>
    setPrefsState((cur) => {
      const next = { ...cur, ...p };
      try {
        localStorage.setItem(PREFS, JSON.stringify(next));
      } catch {
        /* 覚えられなくても表示はできる */
      }
      return next;
    });
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const info = describe(spec);
  const live = spec.kind === "head" || spec.kind === "draft" || spec.kind === "review"; // 今の内容と比べるものは、変わったら読み直す
  const code = !/\.(md|markdown)$/i.test(spec.path); // Markdown 以外は1行ずつ、ソースで出す
  const mode = code ? "source" : prefs.mode;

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

  // Markdown 以外のファイルは、前と後の本文ごとに色を付け、行の番号で引く
  const [hl, setHl] = useState<{ before: Tok[][] | null; after: Tok[][] | null } | null>(null);
  useEffect(() => {
    setHl(null);
    if (!src || !code) return;
    let alive = true;
    Promise.all([highlightLines(spec.path, src.before ?? ""), highlightLines(spec.path, src.after ?? "")]).then(
      ([before, after]) => alive && setHl({ before, after }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [src]);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (body.current && !code && mode === "preview") highlightBlocks(body.current);
  });

  const ops = useMemo(
    () =>
      src && code
        ? diffLines(src.before, src.after)
        : src
        ? diffText(src.before, src.after, (s) => {
            const p = resolveLink(spec.path, s);
            return p === null ? s : api.rawUrl(p);
          })
        : [],
    [src],
  );
  const added = ops.filter((o) => o.op === "add").length;
  const removed = ops.filter((o) => o.op === "del").length;
  const split = prefs.layout === "split";
  const rows = useMemo(() => toRows(ops), [ops]);
  const folded = useMemo(
    () =>
      split
        ? prefs.all
          ? rows.map((item) => ({ kind: "item" as const, item }))
          : fold(rows, (r: Row) => r.same)
        : prefs.all
          ? ops.map((item) => ({ kind: "item" as const, item }))
          : fold(ops, (o: Op) => o.op === "same"),
    [ops, rows, split, prefs.all],
  );
  useEffect(() => setOpened(new Set()), [split, prefs.all]);

  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    followLink(spec.path, a.getAttribute("href") ?? "", onOpen);
  };

  const toks = (o: Op): Tok[] | null => {
    if (!hl || o.unit.ln === undefined) return null;
    const line = (o.op === "del" ? hl.before : hl.after)?.[o.unit.ln];
    return line?.length ? line : null;
  };
  const content = (o: Op) =>
    mode === "source" ? (
      <pre class="dl-src">{toks(o)?.map((t) => (t.cls ? <span class={t.cls}>{t.text}</span> : t.text)) ?? o.unit.source}</pre>
    ) : (
      <div
        class={`dl-body md${o.unit.kind.startsWith("trow:") || o.unit.kind === "thead" ? " dl-table" : ""}`}
        style={o.unit.indent ? { paddingLeft: `${o.unit.indent * 9}px` } : undefined}
        dangerouslySetInnerHTML={{ __html: o.unit.html }}
      />
    );

  const line = (o: Op, key: string | number) => (
    <div key={key} class={`dl dl-${o.op}`}>
      <span class="dl-sign">{o.op === "add" ? "＋" : o.op === "del" ? "−" : ""}</span>
      {content(o)}
    </div>
  );

  const cell = (o: Op | null, side: "l" | "r") =>
    o ? (
      <div class={`dc dc-${o.op}`}>
        <span class="dl-sign">{o.op === "add" ? "＋" : o.op === "del" ? "−" : ""}</span>
        {content(o)}
      </div>
    ) : (
      <div class={`dc dc-none dc-${side}`} />
    );

  const item = (x: Op | Row, key: string | number) =>
    split ? (
      <div key={key} class="dr">
        {cell((x as Row).left, "l")}
        {cell((x as Row).right, "r")}
      </div>
    ) : (
      line(x as Op, key)
    );

  return (
    <div class={`diff${split ? " split" : ""}`}>
      <div class="diff-head">
        <div class="diff-title">
          <span class="diff-kind">{info.title}</span>
          <span class="diff-path" title={spec.path}>
            {spec.path}
          </span>
          <span class="fill" />
          <div class="seg diff-seg">
            <button class={`seg-btn${split ? " on" : ""}`} onClick={() => setPrefs({ layout: "split" })}>
              左右
            </button>
            <button class={`seg-btn${!split ? " on" : ""}`} onClick={() => setPrefs({ layout: "unified" })}>
              1列
            </button>
          </div>
          {!code && (
            <div class="seg diff-seg">
              <button class={`seg-btn${mode === "preview" ? " on" : ""}`} onClick={() => setPrefs({ mode: "preview" })}>
                プレビュー
              </button>
              <button class={`seg-btn${mode === "source" ? " on" : ""}`} onClick={() => setPrefs({ mode: "source" })}>
                ソース
              </button>
            </div>
          )}
          <button class="btn small" onClick={() => onOpen(spec.path)}>
            {code ? "ファイルを開く" : "ノートを開く"}
          </button>
        </div>
        <div class="diff-bar">
          <span class="diff-sub">
            {info.before} → {info.after}
          </span>
          {spec.kind === "claude" && spec.prompt && (
            <span class="diff-prompt" title={spec.prompt}>
              指示：{spec.prompt}
            </span>
          )}
          <span class="fill" />
          {src && (
            <span class="diff-count">
              <span class="add">＋{added}</span> <span class="del">−{removed}</span>
            </span>
          )}
          <label class="diff-all">
            <input type="checkbox" checked={prefs.all} onChange={(e) => setPrefs({ all: (e.target as HTMLInputElement).checked })} />
            変更のない部分も表示
          </label>
        </div>
        {split && (
          <div class="dr dr-head">
            <div class="diff-legend del">− {info.before}</div>
            <div class="diff-legend add">＋ {info.after}</div>
          </div>
        )}
      </div>
      {(spec.kind === "review" || spec.kind === "claude") && src && (
        <ReviewBar spec={spec} isNew={src.before === null} onDone={() => (spec.kind === "review" ? onReviewed?.(spec.path) : reload())} />
      )}
      {error && <div class="note-error">{error}</div>}
      {src && src.before === null && src.after !== null && <div class="diff-note">新しいファイル</div>}
      {src && src.after === null && <div class="diff-note">このファイルは削除されています</div>}
      {src && added + removed === 0 && <div class="diff-note">違いはありません</div>}
      <div class="diff-body" ref={body} onClick={onClick}>
        {folded.map((f, i) =>
          f.kind === "item" ? (
            item(f.item, i)
          ) : opened.has(i) ? (
            (f.items as (Op | Row)[]).map((x, k) => item(x, `${i}-${k}`))
          ) : (
            <button key={i} class="dl-gap" onClick={() => setOpened((o) => new Set(o).add(i))}>
              変更のない {f.items.length} ブロック（クリックで表示）
            </button>
          ),
        )}
      </div>
    </div>
  );
}

/** AI の変更の「承認」「元に戻す」（F-06）。元に戻すは2回押す。 */
function ReviewBar({ spec, isNew, onDone }: { spec: Extract<DiffSpec, { kind: "review" | "claude" }>; isNew: boolean; onDone: () => void }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; warn?: boolean } | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const review = spec.kind === "review";
  const undoLabel = isNew ? "作られたファイルを消す" : review ? "元に戻す" : "この応答の前に戻す";

  const run = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await f();
      setMsg({ text: done });
      onDone();
    } catch (e) {
      setMsg({ text: `できませんでした（${(e as Error).message}）`, warn: true });
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };
  const undo = () => {
    if (!armed) return setArmed(true);
    run(
      () => gitApi.revert(spec.path, spec.kind, spec.kind === "claude" ? spec.id : undefined),
      isNew ? "ファイルを消しました" : "戻しました",
    );
  };

  return (
    <div class="diff-review">
      <span class="diff-review-text">
        {msg ? (
          <span class={msg.warn ? "warn" : ""}>{msg.text}</span>
        ) : review ? (
<b>確認待ち</b>
        ) : (
          ""
        )}
      </span>
      {review && (
        <button class="btn pri" disabled={busy} onClick={() => run(() => gitApi.approve([spec.path]), "承認しました")}>
          承認
        </button>
      )}
      <button class={`btn danger${armed ? " armed" : ""}`} disabled={busy} onClick={undo} title="2回押すと戻します">
        {armed ? "もう一度押すと戻します" : undoLabel}
      </button>
    </div>
  );
}

export function diffLabel(spec: DiffSpec): string {
  const mark = { head: "変更", draft: "未保存", save: "保存", claude: "AI", commit: "履歴", review: "確認" }[spec.kind];
  return `${mark}：${baseName(spec.path)}`;
}
