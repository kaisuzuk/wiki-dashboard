import type { MirrorStatus } from "../api";

type Props = { connected: boolean; wiki: string; mirror: MirrorStatus | null; onRunMirror: () => void };

export function StatusBar({ connected, wiki, mirror, onRunMirror }: Props) {
  const conflicts = mirror?.conflicts?.length ?? 0;
  const last = mirror?.lastSync ? new Date(mirror.lastSync * 1000).toLocaleTimeString("ja-JP") : "未実行";
  return (
    <footer class="status">
      <span class={connected ? "ok" : "ng"}>{connected ? "● 接続中" : "● 再接続中…"}</span>
      <span>Wiki: {wiki}</span>
      <span class="fill" />
      {mirror?.target && (
        <button class={`status-btn${conflicts ? " warn" : ""}`} onClick={onRunMirror} title={mirror.target}>
          {conflicts ? `OneDrive：写し先に新しい変更 ${conflicts}件` : `OneDrive：${last}${mirror.pending ? "（待機中）" : ""}`}
        </button>
      )}
    </footer>
  );
}
