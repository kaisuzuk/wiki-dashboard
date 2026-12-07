/** つぶやき（F-25）：Daily の「## つぶやき」に `- HH:MM 内容` で足す1行メモ。Claude と整理したものは行末に ` → 行き先` が付く。 */
import { useEffect, useState } from "preact/hooks";
import { events } from "./events";

export const TWEET_HEADING = "## つぶやき";
/** Ctrl/⌘+I：「いま」タブのつぶやきの入力欄に移る */
export const TWEET_FOCUS = "wikidash:tweet-focus";
/** 親の Claude のターミナルを開く */
export const OPEN_PARENT = "wikidash:open-parent";

export type Tweet = { date: string; path: string; time: string; text: string; to: { title: string; path: string | null } | null; line: number };

const WRITE_HEADERS = { "content-type": "application/json", "x-wikidash": "1" };

/** 1行にそろえる。「 → 」は整理の印なので、本文では前後の空白を詰める */
export const tweetText = (s: string) => s.replace(/\s+/g, " ").trim().replace(/\s*→\s*/g, "→");

/** Daily につぶやきを1件足した本文。節がなければ「## 下書き」の前（なければ最後）に作る。 */
export function appendTweet(text: string, tweet: string, time: string): string {
  const body = tweetText(tweet);
  if (!body) return text;
  const lines = text.split("\n");
  const item = `- ${time} ${body}`;
  let start = lines.findIndex((l) => l.trim() === TWEET_HEADING);
  if (start < 0) {
    let at = lines.findIndex((l) => l.startsWith("## 下書き"));
    if (at < 0) {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push("");
      at = lines.length;
    }
    lines.splice(at, 0, TWEET_HEADING, "", item, "");
    const out = lines.join("\n");
    return out.endsWith("\n") ? out : out + "\n";
  }
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  let last = end;
  while (last > start + 1 && !lines[last - 1].trim()) last--;
  const head = lines.slice(0, last);
  if (last === start + 1) head.push("");
  const rest = lines.slice(end);
  const out = [...head, item, "", ...rest];
  if (!rest.length && out[out.length - 1] !== "") out.push("");
  return out.join("\n");
}

export const tweetApi = {
  list: (): Promise<Tweet[]> =>
    fetch("/api/tweets")
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j) => j.items as Tweet[]),
  sort: (): Promise<{ delivered: boolean; count: number }> =>
    fetch("/api/tweets/sort", { method: "POST", headers: WRITE_HEADERS }).then((r) => (r.ok ? r.json() : { delivered: false, count: 0 })),
};

/** 直近のつぶやき。Daily が変わったら読み直す。 */
export function useTweets(): Tweet[] | null {
  const [items, setItems] = useState<Tweet[] | null>(null);
  useEffect(() => {
    let timer = 0;
    const load = () => tweetApi.list().then(setItems, () => setItems([]));
    load();
    const off = events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => c.path.startsWith("1_daily/"))) {
        clearTimeout(timer);
        timer = window.setTimeout(load, 200);
      }
    });
    const tick = setInterval(load, 10 * 60_000); // 日付が変わったとき
    return () => (off(), clearTimeout(timer), clearInterval(tick));
  }, []);
  return items;
}

/** 未整理のつぶやきを Claude と整理する：親の Claude に頼み、そのターミナルを開く */
export async function sortWithClaude(): Promise<boolean> {
  const r = await tweetApi.sort().catch(() => ({ delivered: false, count: 0 }));
  if (r.delivered) window.dispatchEvent(new Event(OPEN_PARENT));
  return r.delivered;
}
