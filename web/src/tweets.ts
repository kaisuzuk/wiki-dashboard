/** つぶやき（F-25）：Daily の「## つぶやき」に `- HH:MM 内容` で足す1行メモ。Claude と整理したものは行末に ` → 行き先` が付く。 */
import { useEffect, useState } from "preact/hooks";
import { api, ConflictError } from "./api";
import { events } from "./events";

export const TWEET_HEADING = "## つぶやき";
/** Ctrl/⌘+I：「いま」タブのつぶやきの入力欄に移る */
export const TWEET_FOCUS = "wikidash:tweet-focus";
/** 親の Claude のターミナルを開く */
export const OPEN_PARENT = "wikidash:open-parent";

/** line は最初の行、end は最後の行（1始まり）。複数行のつぶやきは2行目から2つ下げて続ける。 */
export type Tweet = { date: string; path: string; time: string; text: string; to: { title: string; path: string | null } | null; line: number; end: number };
/** 「いま」タブのつぶやきの流れを隠す（localStorage） */
export const TWEET_HIDE = "wikidash.tweets.hidden";

const WRITE_HEADERS = { "content-type": "application/json", "x-wikidash": "1" };

/** 行ごとに空白をそろえ、空の行を除く。「 → 」は整理の印なので、本文では前後の空白を詰める */
export const tweetText = (s: string) =>
  s
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim().replace(/\s*→\s*/g, "→"))
    .filter(Boolean)
    .join("\n");

/** つぶやき1件の行：`- HH:MM 1行目` と、2行目からは2つ下げた行 */
export function tweetLines(time: string, body: string, suffix = ""): string[] {
  const lines = body.split("\n");
  lines[lines.length - 1] += suffix;
  return [`- ${time} ${lines[0]}`, ...lines.slice(1).map((l) => `  ${l}`)];
}

/** Daily につぶやきを1件足した本文。節がなければ「## 下書き」の前（なければ最後）に作る。 */
export function appendTweet(text: string, tweet: string, time: string): string {
  const body = tweetText(tweet);
  if (!body) return text;
  const lines = text.split("\n");
  const item = tweetLines(time, body);
  let start = lines.findIndex((l) => l.trim() === TWEET_HEADING);
  if (start < 0) {
    let at = lines.findIndex((l) => l.startsWith("## 下書き"));
    if (at < 0) {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push("");
      at = lines.length;
    }
    lines.splice(at, 0, TWEET_HEADING, "", ...item, "");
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
  const out = [...head, ...item, "", ...rest];
  if (!rest.length && out[out.length - 1] !== "") out.push("");
  return out.join("\n");
}

/** そのつぶやきの行の範囲（0始まり、end は含まない）。書いた時刻が合わなければ null（ほかで変わった） */
function locate(text: string, t: Tweet): { lines: string[]; start: number; end: number } | null {
  const lines = text.split("\n");
  const start = t.line - 1;
  if (!lines[start]?.match(/^- (\d{1,2}:\d{2})\s/) || lines[start].match(/^- (\d{1,2}:\d{2})/)![1].padStart(5, "0") !== t.time) return null;
  let end = start + 1;
  while (end < lines.length && /^\s{2,}\S/.test(lines[end])) end++;
  return { lines, start, end };
}

/** つぶやきの本文を書き換える（時刻と整理の行き先はそのまま）。本文が空なら変えない。 */
export function editTweet(text: string, t: Tweet, body: string): string | null {
  const at = locate(text, t);
  const clean = tweetText(body);
  if (!at) return null;
  if (!clean) return text;
  const last = at.lines[at.end - 1];
  const suffix = t.to ? (last.match(/\s+→\s+.+$/)?.[0] ?? "") : "";
  at.lines.splice(at.start, at.end - at.start, ...tweetLines(t.time, clean, suffix));
  return at.lines.join("\n");
}

/** つぶやきを消す */
export function deleteTweet(text: string, t: Tweet): string | null {
  const at = locate(text, t);
  if (!at) return null;
  at.lines.splice(at.start, at.end - at.start);
  return at.lines.join("\n");
}

/** Daily のつぶやきを書き換える。ほかで変わってそのつぶやきが見つからなければ false。 */
export async function changeTweet(t: Tweet, change: (text: string) => string | null): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    const cur = await api.readOrNull(t.path);
    if (!cur) return false;
    const next = change(cur.text);
    if (next === null) return false;
    if (next === cur.text) return true;
    try {
      await api.write(t.path, next, cur.hash);
      return true;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
  }
  return false;
}

export const tweetApi = {
  list: (): Promise<Tweet[]> =>
    fetch("/api/tweets")
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j) => j.items as Tweet[]),
  /** keys（`path:line`）を渡すとそのつぶやきだけ、なければ未整理のすべて */
  sort: (keys?: string[]): Promise<{ delivered: boolean; count: number }> =>
    fetch("/api/tweets/sort", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify(keys ? { keys } : {}) }).then((r) =>
      r.ok ? r.json() : { delivered: false, count: 0 },
    ),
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
export const tweetKey = (t: Tweet) => `${t.path}:${t.line}`;

export async function sortWithClaude(keys?: string[]): Promise<boolean> {
  const r = await tweetApi.sort(keys).catch(() => ({ delivered: false, count: 0 }));
  if (r.delivered) window.dispatchEvent(new Event(OPEN_PARENT));
  return r.delivered;
}
