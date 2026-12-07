/** 「いま」タブの下半分のつぶやき（F-25）。LINE のように下に積み上がり、下の欄から足す。整理は Claude との対話で行う。 */
import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { reveal } from "../search";
import { changeToday } from "../recordWork";
import { hhmm, ymd } from "../worklog";
import { appendTweet, sortWithClaude, TWEET_FOCUS, tweetText, useTweets, type Tweet } from "../tweets";

const DOW = "日月火水木金土";

function dayLabel(date: string, today: string): string {
  if (date === today) return "今日";
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}（${DOW[new Date(y, m - 1, d).getDay()]}）`;
}

type Props = { now: Date; onOpen: (path: string) => void };

export function Tweets({ now, onOpen }: Props) {
  const items = useTweets();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const today = ymd(now);
  const unsorted = (items ?? []).filter((t) => !t.to).length;

  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener(TWEET_FOCUS, focus);
    return () => window.removeEventListener(TWEET_FOCUS, focus);
  }, []);
  // 新しいものが見えるように、いちばん下まで送る
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [items?.length]);

  const send = async () => {
    const body = tweetText(text);
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      const at = hhmm(new Date());
      if (await changeToday((t) => appendTweet(t, body, at))) setText("");
      else setError("書き込めませんでした。もう一度送ってください");
    } catch {
      setError("書き込めませんでした。もう一度送ってください");
    } finally {
      setBusy(false);
    }
  };

  const sort = async () => {
    setError(null);
    if (!(await sortWithClaude())) setError("Wiki の Claude に渡せませんでした");
  };

  let prev = "";
  return (
    <section class="tw">
      <div class="tw-head">
        <span class="tw-title">つぶやき</span>
        {unsorted > 0 && <span class="tw-count">未整理 {unsorted}件</span>}
        <span class="fill" />
        {unsorted > 0 && (
          <button class="btn small" onClick={sort}>
            Claude と整理
          </button>
        )}
      </div>
      <div class="tw-list" ref={list}>
        <div class="tw-items">
          {(items ?? []).map((t) => {
            const sep = t.date !== prev ? <div class="tw-day">{dayLabel(t.date, today)}</div> : null;
            prev = t.date;
            return (
              <Fragment key={`${t.path}:${t.line}`}>
                {sep}
                <Bubble t={t} onOpen={onOpen} />
              </Fragment>
            );
          })}
        </div>
      </div>
      {error && <div class="rec-error">{error}</div>}
      <div class="tw-in">
        <input
          ref={input}
          value={text}
          placeholder="つぶやく（Ctrl/⌘+I）"
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              send();
            }
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
        />
        <button class="btn pri small" disabled={busy || !tweetText(text)} onClick={send}>
          送る
        </button>
      </div>
    </section>
  );
}

function Bubble({ t, onOpen }: { t: Tweet; onOpen: Props["onOpen"] }) {
  const to = t.to;
  return (
    <div class="tw-row">
      <span class="tw-time">{t.time}</span>
      <div class={`tw-b${to ? " done" : ""}`} onDblClick={() => (reveal(t.path, t.line, ""), onOpen(t.path))} title={t.text}>
        {t.text}
        {to &&
          (to.path ? (
            <button class="tw-to" onClick={() => onOpen(to.path!)}>
              → {to.title}
            </button>
          ) : (
            <span class="tw-to plain">→ {to.title}</span>
          ))}
      </div>
    </div>
  );
}
