import { useEffect, useState } from "preact/hooks";
import { api, type FileData } from "../api";
import { events } from "../events";

type Props = { path: string };

/** ノートの表示。M1 で整形表示とブロック編集に置き換える。外部で変わったらすぐ読み直す（F-07）。 */
export function NoteView({ path }: Props) {
  const [file, setFile] = useState<FileData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    let alive = true;
    setFile(null);
    setError(null);
    api.read(path).then(
      (f) => alive && setFile(f),
      () => alive && setError("読み込めませんでした"),
    );
    return () => {
      alive = false;
    };
  }, [path]);

  useEffect(
    () =>
      events.on((ev) => {
        if (ev.type !== "files") return;
        const c = ev.changes.find((x) => x.path === path);
        if (!c) return;
        if (c.kind === "deleted") {
          setError("このファイルは削除されました");
          return;
        }
        if (file && c.hash === file.hash) return;
        api.read(path).then((f) => {
          setFile(f);
          if (!c.self) {
            setFlash(true);
            setTimeout(() => setFlash(false), 1500);
          }
        });
      }),
    [path, file],
  );

  return (
    <div class={`note${flash ? " flash" : ""}`}>
      <div class="note-head">
        <div class="note-path">{path}</div>
        {file && <div class="note-meta">更新 {new Date(file.mtime * 1000).toLocaleString("ja-JP")}</div>}
      </div>
      {error && <div class="note-error">{error}</div>}
      {file && <pre class="note-raw">{file.text}</pre>}
    </div>
  );
}
