import { useCallback, useEffect, useState } from "preact/hooks";
import { api, parentDir, type Entry } from "../api";
import { events } from "../events";

type Props = { activePath: string | null; onOpen: (path: string) => void };

/** フォルダーは開いたときに中身を読み込む。追加・削除の通知でそのフォルダーだけ読み直す。 */
export function Explorer({ activePath, onOpen }: Props) {
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));

  const load = useCallback(async (dir: string) => {
    try {
      const res = await api.tree(dir);
      setChildren((c) => ({ ...c, [dir]: res.entries }));
    } catch {
      setChildren((c) => {
        const next = { ...c };
        delete next[dir];
        return next;
      });
    }
  }, []);

  useEffect(() => {
    load("");
  }, [load]);

  useEffect(
    () =>
      events.on((ev) => {
        if (ev.type !== "files") return;
        const dirs = new Set(ev.changes.filter((c) => c.kind !== "modified").map((c) => parentDir(c.path)));
        dirs.forEach((d) => {
          if (d === "" || children[d]) load(d);
        });
      }),
    [children, load],
  );

  const toggle = (dir: string) => {
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        if (!children[dir]) load(dir);
      }
      return next;
    });
  };

  const renderDir = (dir: string, depth: number): preact.JSX.Element[] =>
    (children[dir] ?? []).flatMap((e) => {
      const isOpen = open.has(e.path);
      const row = (
        <div
          key={e.path}
          class={`tree-row${e.path === activePath ? " active" : ""}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={e.path}
          onClick={() => (e.kind === "dir" ? toggle(e.path) : onOpen(e.path))}
        >
          <span class="tree-twisty">{e.kind === "dir" ? (isOpen ? "⌄" : "›") : ""}</span>
          <span class="tree-name">{e.name}</span>
        </div>
      );
      return e.kind === "dir" && isOpen ? [row, ...renderDir(e.path, depth + 1)] : [row];
    });

  return (
    <div class="explorer">
      <div class="pane-title">エクスプローラー</div>
      <div class="tree">{renderDir("", 0)}</div>
    </div>
  );
}
