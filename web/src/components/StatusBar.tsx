import type { MirrorStatus } from "../api";

type Props = { connected: boolean; wiki: string; mirror: MirrorStatus | null; unsaved: number; onUnsaved: () => void; onRunMirror: () => void };

export function StatusBar({ connected, wiki, mirror, unsaved, onUnsaved, onRunMirror }: Props) {
  const conflicts = mirror?.conflicts?.length ?? 0;
  const last = mirror?.lastSync ? new Date(mirror.lastSync * 1000).toLocaleTimeString("ja-JP") : "未実行";
  return (
    <footer class="status">
      <span class={connected ? "ok" : "ng"}>{connected ? "● 接続中" : "● 再接続中…"}</span>
      <span>Wiki: {wiki}</span>
      {unsaved > 0 && (
        <button class="status-btn warn" onClick={onUnsaved} title="変更と履歴の「未保存」を開く">
          未保存 {unsaved}件
        </button>
      )}
      <span class="fill" />
      {mirror?.target && (
        <button class={`status-btn${conflicts ? " warn" : ""}`} onClick={onRunMirror} title={mirror.target}>
          {conflicts ? `OneDrive：写し先に新しい変更 ${conflicts}件` : `OneDrive：${last}${mirror.pending ? "（待機中）" : ""}`}
        </button>
      )}
    </footer>
  );
}
