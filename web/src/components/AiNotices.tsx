import { useState } from "preact/hooks";
import { useAi } from "../ai";
import type { AiItem } from "../api";

const SEEN = "wikidash.aiSeen";
/** 応答の終わりを知らせる長さ（分） */
const RECENT = 60;

const load = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? "{}");
  } catch {
    return {};
  }
};

const name = (it: AiItem) => (it.session === "wiki" ? "Wiki" : it.title);

/** AI の知らせ：許可待ちと、応答が終わったもの（行を押すとその AI のターミナルを開く。応答の終わりは開くまで、1時間まで） */
export function AiNotices({ now, onOpen }: { now: Date; onOpen: (session: string, term: string) => void }) {
  const items = useAi();
  const [seen, setSeen] = useState(load);
  const open = (it: AiItem) => {
    if (it.finished) {
      const next = { ...seen, [it.term]: it.finished };
      localStorage.setItem(SEEN, JSON.stringify(next));
      setSeen(next);
    }
    onOpen(it.session, it.term);
  };
  const waiting = items.filter((i) => i.state === "waiting");
  const done = items.filter((i) => i.state === "idle" && i.finished && seen[i.term] !== i.finished && now.getTime() - i.finished * 1000 < RECENT * 60_000);
  return (
    <section class="np-sec">
      <div class="np-head">AI</div>
      {waiting.length + done.length === 0 && <div class="np-none">知らせはありません</div>}
      {waiting.map((it) => (
        <button class="np-row np-link" key={it.term} title={it.notice || it.prompt} onClick={() => open(it)}>
          <span class="np-dot warn" />
          <b class="np-what">許可待ち</b>
          <span class="np-title">{name(it)}</span>
          <span class="np-arrow">›</span>
        </button>
      ))}
      {done.map((it) => (
        <button class="np-row np-link" key={it.term} title={it.prompt} onClick={() => open(it)}>
          <span class="np-dot" />
          <span class="np-what">応答が終わった</span>
          <span class="np-title">{name(it)}</span>
          <span class="np-arrow">›</span>
        </button>
      ))}
    </section>
  );
}
