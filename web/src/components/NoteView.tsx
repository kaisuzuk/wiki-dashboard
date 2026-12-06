import { useEffect, useRef, useState } from "preact/hooks";
import { useReveal } from "./useReveal";
import { api } from "../api";
import { events } from "../events";
import { label } from "./RightSidebar";
import { LiveNote } from "./LiveNote";

/** タスクと案件のノートから新しい作業を始められる */
const workable = (p: string) => /\.md$/i.test(p) && (p.startsWith("3_tasks/") || /^2_projects\/[^/]+\/README\.md$/i.test(p)) && !/\/_[^/]*$/.test(p);

type Props = { path: string; onOpen: (path: string) => void; onNewWork?: (title: string, related: string) => void };

const isMarkdown = (p: string) => p.toLowerCase().endsWith(".md");
const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);

/** Markdown はライブプレビューで編集する（F-40）。画像はそのまま、ほかのファイルは本文を読むだけで出す。 */
export function NoteView({ path, onOpen, onNewWork }: Props) {
  if (isMarkdown(path)) {
    return <LiveNote path={path} onOpen={onOpen} onNewWork={onNewWork && workable(path) ? () => onNewWork(label(path), path) : undefined} />;
  }
  if (isImage(path)) {
    return (
      <div class="note">
        <div class="note-image">
          <img src={api.rawUrl(path)} alt={path} />
        </div>
      </div>
    );
  }
  return <RawFile path={path} />;
}

/** Markdown でも画像でもないファイル。ほかで変わったら読み直す（F-07） */
function RawFile({ path }: { path: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api.read(path).then((f) => (setText(f.text), setError(null)), () => setError("読み込めませんでした"));
    void load();
    return events.on((ev) => {
      if (ev.type !== "files") return;
      const c = ev.changes.find((x) => x.path === path);
      if (!c) return;
      if (c.kind === "deleted") setError("このファイルは削除されました");
      else void load();
    });
  }, [path]);
  const root = useRef<HTMLDivElement>(null);
  useReveal(path, root, text !== null);
  return (
    <div class="note" ref={root}>
      {error && <div class="note-error">{error}</div>}
      {text !== null && <pre class="note-raw">{text}</pre>}
    </div>
  );
}
