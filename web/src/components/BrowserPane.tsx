import { useState } from "preact/hooks";

export const BROWSER_PANE = ":browser";
const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

export function previewUrl(input: string, dashboard: URL): string | null {
  try {
    const value = input.trim();
    const url = new URL(/^(localhost|127\.0\.0\.1)(?:[:/]|$)/i.test(value) ? `http://${value}` : value);
    if (!LOOPBACK.has(url.hostname) || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    if (url.origin === dashboard.origin || (LOOPBACK.has(dashboard.hostname) && (url.port || (url.protocol === "https:" ? "443" : "80")) ===
      (dashboard.port || (dashboard.protocol === "https:" ? "443" : "80")))) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function BrowserPane({ url, onUrl }: { url: string; onUrl: (url: string) => void }) {
  const [address, setAddress] = useState(url);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState(false);
  const safeUrl = url ? previewUrl(url, new URL(window.location.href)) : null;

  return (
    <div class="browser-pane">
      <form class="browser-bar" onSubmit={(e) => {
        e.preventDefault();
        const next = previewUrl(address, new URL(window.location.href));
        setError(next === null);
        if (!next) return;
        setAddress(next);
        if (next === safeUrl) setReload((n) => n + 1);
        else onUrl(next);
      }}>
        <input aria-label="ローカルページのURL" value={address} onInput={(e) => setAddress(e.currentTarget.value)}
          placeholder="http://localhost:3000" spellcheck={false} required />
        <button class="btn small" type="submit">開く</button>
        {safeUrl && (
          <>
            <button class="btn small" type="button" onClick={() => setReload((n) => n + 1)}>再読み込み</button>
            <a class="btn small" href={safeUrl} target="_blank" rel="noopener noreferrer">別タブ</a>
          </>
        )}
      </form>
      {error && <p class="note-error browser-message" role="status">別のポートで動く localhost または 127.0.0.1 のURLを入力してください。</p>}
      {safeUrl && (
        <iframe key={`${safeUrl}:${reload}`} src={safeUrl} title="ローカルブラウザ"
          sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" referrerPolicy="no-referrer" />
      )}
    </div>
  );
}
