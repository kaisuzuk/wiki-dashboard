import { useEffect, useState } from "preact/hooks";
import { startWork } from "../recordWork";
import { loadOptions } from "./RightSidebar";

/** 新しい作業：作業名と関連を入れて、今日の Daily に作業記録を始める。作業はダッシュボードの外で行う。 */
export function NewWork({ onRecorded, title: initialTitle, related: initial }: {
  onRecorded: () => void; title?: string; related?: string | null;
}) {
  const [title, setTitle] = useState(initialTitle ?? "");
  const [related, setRelated] = useState(initial ?? "");
  const [options, setOptions] = useState<{ path: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void loadOptions().then(setOptions), []);

  const ready = !busy && !!title.trim();
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      if (await startWork(title.trim(), related || null)) onRecorded();
      else setError("作業記録を始められませんでした");
    } catch (e) {
      setError(`始められませんでした（${(e as Error).message}）`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="sess-page">
      <h1 class="sess-h">新しい作業</h1>
      <div class="sess-form">
        <label class="sess-field">
          <span>作業名</span>
          <input
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && ready && create()}
          />
        </label>
        <label class="sess-field">
          <span>関連</span>
          <select value={related} onChange={(e) => setRelated(e.currentTarget.value)}>
            <option value="">なし</option>
            {options.map((o) => (
              <option key={o.path} value={o.path}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div class="sess-actions">
          <button class="btn pri" disabled={!ready} onClick={create}>
            記録を始める
          </button>
          {error && <span class="warn">{error}</span>}
        </div>
      </div>
    </div>
  );
}
