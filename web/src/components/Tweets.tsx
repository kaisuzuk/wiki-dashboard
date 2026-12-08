/**
 * 「いま」タブの下半分のつぶやき（F-25）。LINE のように下に積み上がり、下の欄から足す（Shift+Enter で改行）。
 * 吹き出しにマウスを置くと編集・削除。流れは隠せる（入力欄は残す）。整理は選んだものを Claude との対話で行う。
 */
import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { reveal } from "../search";
import { changeToday } from "../recordWork";
import { hhmm, ymd } from "../worklog";
import {
  appendTweet,
  changeTweet,
  deleteTweet,
  editTweet,
  sortWithClaude,
  TWEET_FOCUS,
  TWEET_HIDE,
  tweetKey,
  tweetText,
  useTweets,
  type Tweet,
} from "../tweets";

const DOW = "日月火水木金土";

function dayLabel(date: string, today: string): string {
  if (date === today) return "今日";
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}（${DOW[new Date(y, m - 1, d).getDay()]}）`;
}

type Props = { now: Date; onOpen: (path: string) => void };

const MAX_ROWS = 5;
const rowsOf = (s: string) => Math.min(MAX_ROWS, s.split("\n").length);

function loadHidden(): boolean {
  try {
    return localStorage.getItem(TWEET_HIDE) === "1";
  } catch {
    return false;
  }
}

/** Enter で決める（Shift+Enter は改行）、Esc でやめる */
function keys(e: KeyboardEvent, ok: () => void, cancel: () => void) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    ok();
  }
  if (e.key === "Escape") {
    e.preventDefault();
    cancel();
  }
}

export function Tweets({ now, onOpen }: Props) {
  const items = useTweets();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHiddenState] = useState(loadHidden);
  const [picking, setPicking] = useState<Set<string> | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const today = ymd(now);
  const unsorted = (items ?? []).filter((t) => !t.to).length;
  const showList = !hidden || picking !== null;

  const setHidden = (v: boolean) => {
    setHiddenState(v);
    try {
      localStorage.setItem(TWEET_HIDE, v ? "1" : "0");
    } catch {
      /* 覚えられなくても切り替えはできる */
    }
  };

  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener(TWEET_FOCUS, focus);
    return () => window.removeEventListener(TWEET_FOCUS, focus);
  }, []);
  // 新しいものが見えるように、いちばん下まで送る
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [items?.length, showList]);

  const change = async (t: Tweet, f: (text: string) => string | null): Promise<boolean> => {
    setError(null);
    try {
      if (await changeTweet(t, f)) return true;
      setError("つぶやきが見つかりませんでした（ほかで変わりました）");
    } catch {
      setError("書き込めませんでした");
    }
    return false;
  };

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

  const startPick = () => {
    setError(null);
    setEditing(null);
    setPicking(new Set((items ?? []).filter((t) => !t.to).map(tweetKey)));
  };
  const toggle = (k: string) =>
    setPicking((cur) => {
      const next = new Set(cur);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const sort = async () => {
    if (!picking?.size) return;
    setError(null);
    if (await sortWithClaude([...picking])) setPicking(null);
    else setError("Wiki の Claude に渡せませんでした");
  };

  let prev = "";
  return (
    <section class="tw">
      <div class="tw-head">
        {picking ? (
          <>
            <span class="tw-title">整理する</span>
            <span class="tw-count">{picking.size}件</span>
            <span class="fill" />
            <button class="btn pri small" disabled={!picking.size} onClick={sort}>
              Claude に渡す
            </button>
            <button class="btn small" onClick={() => setPicking(null)}>
              やめる
            </button>
          </>
        ) : (
          <>
            <span class="tw-title">つぶやき</span>
            {unsorted > 0 && <span class="tw-count">未整理 {unsorted}件</span>}
            <span class="fill" />
            {(items ?? []).length > 0 && !hidden && (
              <button class="btn small" onClick={startPick}>
                Claude と整理
              </button>
            )}
            <button class="btn small" onClick={() => setHidden(!hidden)}>
              {hidden ? "表示" : "隠す"}
            </button>
          </>
        )}
      </div>
      <div class={`tw-list${showList ? "" : " off"}`} ref={list}>
        {showList && (
          <div class="tw-items">
            {(items ?? []).map((t) => {
              const sep = t.date !== prev ? <div class="tw-day">{dayLabel(t.date, today)}</div> : null;
              prev = t.date;
              const k = tweetKey(t);
              return (
                <Fragment key={k}>
                  {sep}
                  <Bubble
                    t={t}
                    onOpen={onOpen}
                    picked={picking ? picking.has(k) : null}
                    onPick={() => toggle(k)}
                    editing={editing === k}
                    onEdit={(v) => setEditing(v ? k : null)}
                    onSave={async (body) => {
                      if (await change(t, (text) => editTweet(text, t, body))) setEditing(null);
                    }}
                    onDelete={() => change(t, (text) => deleteTweet(text, t))}
                  />
                </Fragment>
              );
            })}
          </div>
        )}
      </div>
      {error && <div class="rec-error">{error}</div>}
      <div class="tw-in">
        <textarea
          ref={input}
          value={text}
          rows={rowsOf(text)}
          placeholder="つぶやく（Ctrl/⌘+I）"
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => keys(e, send, () => (e.target as HTMLTextAreaElement).blur())}
        />
        <button class="btn pri small" disabled={busy || !tweetText(text)} onClick={send}>
          送る
        </button>
      </div>
    </section>
  );
}

type BubbleProps = {
  t: Tweet;
  onOpen: Props["onOpen"];
  picked: boolean | null;
  onPick: () => void;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSave: (body: string) => void;
  onDelete: () => void;
};

function Bubble({ t, onOpen, picked, onPick, editing, onEdit, onSave, onDelete }: BubbleProps) {
  const to = t.to;
  const [draft, setDraft] = useState(t.text);
  const [armed, setArmed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(t.text);
    const el = box.current;
    if (el) (el.focus(), el.setSelectionRange(el.value.length, el.value.length));
  }, [editing]);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  if (editing)
    return (
      <div class="tw-row">
        <div class="tw-edit">
          <textarea
            ref={box}
            value={draft}
            rows={Math.max(2, rowsOf(draft))}
            onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => keys(e, () => onSave(draft), () => onEdit(false))}
          />
          <div class="tw-edit-btns">
            <button class="btn small" onClick={() => onEdit(false)}>
              やめる
            </button>
            <button class="btn pri small" disabled={!tweetText(draft)} onClick={() => onSave(draft)}>
              保存
            </button>
          </div>
        </div>
      </div>
    );

  return (
    <div class={`tw-row${picked !== null ? " picking" : ""}`} onClick={picked !== null ? onPick : undefined}>
      {picked !== null ? (
        <input type="checkbox" class="tw-pick" checked={picked} onClick={(e) => e.stopPropagation()} onChange={onPick} />
      ) : (
        <span class="tw-acts">
          <button class="link-btn" onClick={() => onEdit(true)}>
            編集
          </button>
          <button class={`link-btn${armed ? " warn" : ""}`} onClick={() => (armed ? (setArmed(false), onDelete()) : setArmed(true))}>
            {armed ? "もう一度で削除" : "削除"}
          </button>
        </span>
      )}
      <span class="tw-time">{t.time}</span>
      <div
        class={`tw-b${to ? " done" : ""}`}
        onDblClick={picked === null ? () => (reveal(t.path, t.line, ""), onOpen(t.path)) : undefined}
        title={t.text}
      >
        {t.text}
        {to &&
          (to.path ? (
            <button class="tw-to" onClick={(e) => (e.stopPropagation(), picked === null && onOpen(to.path!))}>
              → {to.title}
            </button>
          ) : (
            <span class="tw-to plain">→ {to.title}</span>
          ))}
      </div>
    </div>
  );
}
